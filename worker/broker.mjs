import http from 'node:http'
import https from 'node:https'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {once} from 'node:events'

const endpoint='https://api.openai.com/v1/responses'
const limits={timeoutMs:1200000,maxRequests:64,maxRequestBytes:8*1024*1024,maxResponseBytes:16*1024*1024}

function options(host,token,signal){
  const config=[
    'model_provider="happy"',
    'model_providers.happy.name="Happy"',
    `model_providers.happy.base_url="http://${host}/v1"`,
    'model_providers.happy.wire_api="responses"',
    'model_providers.happy.env_key="HAPPY_BROKER_TOKEN"',
    'model_providers.happy.requires_openai_auth=false',
    'model_providers.happy.supports_websockets=false',
    'shell_environment_policy.exclude=["HAPPY_BROKER_TOKEN"]'
  ]
  return {args:config.flatMap(value=>['-c',value]),env:{HAPPY_BROKER_TOKEN:token},signal}
}

function authorized(req,host,token){
  const auth=req.headersDistinct.authorization
  if(req.headers.host!==host||req.headersDistinct.host?.length!==1||auth?.length!==1)return false
  const expected=Buffer.from('Bearer '+token),actual=Buffer.from(auth[0],'latin1')
  return actual.length===expected.length&&timingSafeEqual(actual,expected)
}

function fail(res,status){
  if(res.destroyed||res.headersSent)return res.destroy()
  res.writeHead(status,{'content-type':'application/json','connection':'close'}).end('{}')
}

// Rebuild JSON so escaped strings cannot smuggle the local bearer into model input.
async function readInput(req,limit,privateText){
  const chunks=[]
  let size=0
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    size+=chunk.length
    if(size>limit)return null
    chunks.push(chunk)
  }
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  if(value?.stream!==true||typeof value.model!=='string'||!value.model||
    !(Array.isArray(value.input)||typeof value.input==='string')||value.background)throw Error()
  value.store=false
  const body=JSON.stringify(value)
  if(privateText(body))throw Error()
  return Buffer.byteLength(body)>limit?null:body
}

// Never reuse a client URL, headers, proxy settings or connection for the authenticated hop.
function post(body,apiKey,signal){
  return new Promise((resolve,reject)=>{
    const request=https.request(endpoint,{
      method:'POST',agent:false,rejectUnauthorized:true,signal,
      headers:{authorization:'Bearer '+apiKey,'content-type':'application/json',
        accept:'text/event-stream','content-length':Buffer.byteLength(body)}
    },resolve)
    request.on('error',reject)
    request.setTimeout(120000,()=>request.destroy())
    request.end(body)
  })
}

// Parse complete SSE events before releasing them. Even a 200 stream can contain API errors.
async function stream(upstream,res,limit,privateText,signal){
  if(upstream.statusCode!==200||!/^text\/event-stream(?:\s*;|$)/i.test(upstream.headers['content-type']||'')||
    upstream.headers['content-encoding'])throw Error()
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let pending='',size=0,completed=false,afterCR=false
  for await(const chunk of upstream){
    size+=chunk.length
    if(size>limit)throw Error()
    // Normalize CR immediately. A following LF belongs to that same newline,
    // even if the two bytes arrive in separate HTTP chunks.
    let part=decoder.decode(chunk,{stream:true})
    if(!part)continue
    if(afterCR&&part.startsWith('\n'))part=part.slice(1)
    afterCR=part.endsWith('\r')
    const frames=(pending+part.replace(/\r\n?/g,'\n')).split('\n\n')
    pending=frames.pop()
    for(const frame of frames){
      const data=frame.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5)).join('\n').trim()
      if(!data||data==='[DONE]')continue
      const event=JSON.parse(data)
      if(typeof event?.type!=='string'||!/^response\.[a-z0-9_.-]+$/.test(event.type)||
        event.type==='response.failed'||event.error||event.response?.error||event.response?.status==='failed')throw Error()
      const output=JSON.stringify(event)
      if(privateText(output))throw Error()
      if(!res.headersSent)res.writeHead(200,{'content-type':'text/event-stream','connection':'close'})
      if(!res.write(`event: ${event.type}\ndata: ${output}\n\n`))await once(res,'drain',{signal})
      if(event.type==='response.completed')completed=true
    }
  }
  if(!completed||pending.trim()||decoder.decode())throw Error()
  res.end()
}

export async function withModel({apiKey,signal,...settings},callback){
  if(typeof apiKey!=='string'||!/^[A-Za-z0-9._-]{1,512}$/.test(apiKey)||signal?.aborted)throw Error('model')
  const bounds={...limits}
  for(const [key,value] of Object.entries(settings)){
    if(!Object.hasOwn(limits,key)||!Number.isSafeInteger(value)||value<1||value>limits[key])throw Error('model')
    bounds[key]=value
  }
  const token=randomBytes(32).toString('hex')
  const privateText=text=>text.includes(token)||text.includes(apiKey)
  const lifetime=new AbortController()
  const active=signal?AbortSignal.any([signal,lifetime.signal]):lifetime.signal
  let host,busy=false,count=0,closed,timer
  async function handle(req,res){
    if(active.aborted||!authorized(req,host,token))return fail(res,403)
    if(req.method!=='POST'||req.url!=='/v1/responses')return fail(res,404)
    if(req.headersDistinct['content-type']?.length!==1||!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'])||
      req.headers['content-encoding']!==undefined)return fail(res,415)
    if(busy||count>=bounds.maxRequests)return fail(res,429)
    count++
    busy=true
    const client=new AbortController()
    const current=AbortSignal.any([client.signal,active])
    res.once('close',()=>client.abort())
    let upstream,body
    try{
      try{body=await readInput(req,bounds.maxRequestBytes,privateText)}catch{return fail(res,400)}
      if(body===null)return fail(res,413)
      current.throwIfAborted()
      upstream=await post(body,apiKey,current)
      await stream(upstream,res,bounds.maxResponseBytes,privateText,current)
    }finally{
      upstream?.destroy()
      busy=false
    }
  }
  const server=http.createServer({maxHeaderSize:16384,requestTimeout:30000,headersTimeout:10000},
    (req,res)=>handle(req,res).catch(()=>fail(res,502)))
  server.maxConnections=8
  server.maxRequestsPerSocket=1
  server.on('clientError',(_,socket)=>socket.destroy())
  server.on('error',()=>lifetime.abort())
  function stop(){
    closed??=new Promise(resolve=>{
      server.close(()=>resolve())
      server.closeAllConnections()
    })
    return closed
  }
  try{
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    host='127.0.0.1:'+server.address().port
    active.throwIfAborted()
    active.addEventListener('abort',stop,{once:true})
    timer=setTimeout(()=>lifetime.abort(),bounds.timeoutMs)
    const result=await callback(options(host,token,active))
    active.throwIfAborted()
    return result
  }catch{throw Error('model')}
  finally{
    clearTimeout(timer)
    lifetime.abort()
    await stop()
  }
}
