import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'
import {once} from 'node:events'
import {withModel} from '../worker/broker.mjs'

const apiKey='synthetic-upstream-only'
const input=JSON.stringify({model:'example',input:'Hello',stream:true})
const completed='data: {"type":"response.completed","response":{"status":"completed"}}\n\n'
const ok=res=>res.writeHead(200,{'content-type':'text/event-stream'}).end(completed)

// Intercept the production TLS boundary before any DNS lookup. Only loopback sockets are used.
async function fake(t,reply=ok){
  const calls=[]
  const server=http.createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req)body+=chunk
    calls.push({body,headers:req.headers})
    reply(res,calls.length)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();server.closeAllConnections()})
  const requests=[]
  t.mock.method(https,'request',(url,options,callback)=>{
    requests.push({url,options})
    return http.request(`http://127.0.0.1:${server.address().port}`,options,callback)
  })
  return {calls,requests}
}

function access({args,env}){
  const base=args.find(arg=>arg.startsWith('model_providers.happy.base_url='))
  return {url:JSON.parse(base.split('=')[1])+'/responses',token:env.HAPPY_BROKER_TOKEN}
}

function request({url,token},{headers={},body=input,method='POST',path}={}){
  return new Promise((resolve,reject)=>{
    const req=http.request(url,{method,...(path?{path}:{}),agent:false,signal:AbortSignal.timeout(4000),
      headers:{'content-type':'application/json',authorization:'Bearer '+token,...headers}},resolve)
    req.on('error',reject)
    req.end(body)
  })
}
async function read(res){
  let text=''
  res.setEncoding('utf8')
  for await(const chunk of res)text+=chunk
  return text
}
async function call(auth,options){
  const res=await request(auth,options)
  return {status:res.statusCode,headers:res.headers,text:await read(res)}
}

// Keep test assertion diagnostics outside the supervisor's intentionally generic error boundary.
async function run(check,settings={}){
  let failure
  try{
    return await withModel({apiKey,...settings},async options=>{
      try{return await check(access(options),options)}catch(error){failure=error;throw error}
    })
  }catch(error){throw failure||error}
}

test('ephemeral CLI config, fixed authenticated target and fresh headers on both hops',async t=>{
  const {requests,calls}=await fake(t,res=>{
    res.setHeader('set-cookie','private')
    res.setHeader('x-detail',apiKey)
    ok(res)
  })
  let first
  const result=await run(async(auth,{args,env,signal})=>{
    first=auth
    assert.match(auth.url,/^http:\/\/127\.0\.0\.1:\d+\/v1\/responses$/)
    assert.match(auth.token,/^[0-9a-f]{64}$/)
    assert.deepEqual(Object.keys(env),['HAPPY_BROKER_TOKEN'])
    assert.ok(!JSON.stringify({args,env}).includes(apiKey))
    assert.ok(!JSON.stringify(args).includes(auth.token))
    assert.ok(args.includes('model_provider="happy"'))
    assert.ok(args.includes('model_providers.happy.wire_api="responses"'))
    assert.ok(args.includes('model_providers.happy.env_key="HAPPY_BROKER_TOKEN"'))
    assert.ok(args.includes('shell_environment_policy.exclude=["HAPPY_BROKER_TOKEN"]'))
    assert.equal(signal.aborted,false)
    const response=await call(auth,{headers:{cookie:'private','x-forwarded-host':'other.invalid','openai-organization':'example'}})
    assert.equal(response.status,200)
    assert.match(response.text,/response\.completed/)
    assert.ok(!JSON.stringify(response).includes(apiKey))
    assert.equal(response.headers['set-cookie'],undefined)
    return 7
  })
  assert.equal(result,7)
  assert.equal(requests.length,1)
  const [{url,options}]=requests
  assert.equal(url,'https://api.openai.com/v1/responses')
  assert.equal(options.method,'POST')
  assert.equal(options.agent,false)
  assert.equal(options.rejectUnauthorized,true)
  assert.deepEqual(Object.keys(options.headers).sort(),['accept','authorization','content-length','content-type'])
  assert.equal(calls[0].headers.authorization,'Bearer '+apiKey)
  assert.deepEqual(JSON.parse(calls[0].body),{...JSON.parse(input),store:false})
  assert.ok(!JSON.stringify(calls).includes(first.token))
  await assert.rejects(request(first),{code:'ECONNREFUSED'})
  await run(async auth=>{
    assert.notEqual(auth.token,first.token)
    assert.equal((await call({...auth,token:first.token})).status,403)
  })
})

test('deny other hosts, methods, targets, tokens, encodings and invalid payloads before TLS',async t=>{
  const {requests}=await fake(t)
  await run(async auth=>{
    const denied=async(options,status)=>assert.equal((await call(auth,options)).status,status)
    await denied({headers:{host:'other.invalid'}},403)
    await denied({headers:{authorization:'Bearer '+'0'.repeat(64)}},403)
    await denied({headers:{authorization:['Bearer '+auth.token,'Bearer '+auth.token]}},403)
    await denied({method:'GET',body:''},404)
    for(const path of ['/v1/responses?a=1','/v1/responses/','/v1/files','/v1/../v1/responses','https://other.invalid/v1/responses']){
      await denied({path},404)
    }
    await denied({headers:{'content-type':'text/plain'}},415)
    await denied({headers:{'content-encoding':'gzip'}},415)
    for(const body of ['{','null','{}',input.replace('true','false'),input.replace('Hello',apiKey),input.replace('Hello',auth.token)]){
      const response=await call(auth,{body})
      assert.equal(response.status,400)
      assert.equal(response.text,'{}')
    }
  })
  assert.equal(requests.length,0)
})

test('JSON escapes hide the raw identifier but decode exactly before broker rejection',async t=>{
  const {requests}=await fake(t)
  function escaped(value){
    // Escaping only a leading digit still leaves the raw value at the end of its escape.
    const encoded=value.replace(/./g,char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0'))
    const body=input.replace('Hello',encoded)
    assert.equal(JSON.parse(body).input,value)
    assert.equal(body.includes(value),false)
    return body
  }
  for(const first of '0123456789abcdef')escaped(first+'a'.repeat(63))
  await run(async auth=>{
    for(const value of [apiKey,auth.token]){
      const response=await call(auth,{body:escaped(value)})
      assert.equal(response.status,400)
      assert.equal(response.text,'{}')
    }
    assert.equal(requests.length,0)
    assert.equal((await call(auth,{body:escaped('ordinary-input')})).status,200)
    assert.equal(requests.length,1)
  })
})

test('request and response sizes, per-invocation quota and configuration caps',async t=>{
  const {requests}=await fake(t)
  await run(async auth=>{
    assert.equal((await call(auth,{body:'A'.repeat(256)})).status,413)
    assert.equal((await call(auth)).status,502)
    assert.equal((await call(auth)).status,429)
  },{maxRequestBytes:128,maxResponseBytes:20,maxRequests:2})
  assert.equal(requests.length,1)
  for(const invalid of [{apiKey:''},{apiKey:'a\nb'},{maxRequests:65},{timeoutMs:0},{maxRequestBytes:NaN},
    {endpoint:'https://other.invalid'},{signal:AbortSignal.abort()}]){
    let entered=false
    await assert.rejects(withModel({apiKey,...invalid},()=>{entered=true}),/^Error: model$/)
    assert.equal(entered,false)
  }
})

test('no redirects, raw upstream status, error body, headers, SSE error or reflected credentials',async t=>{
  let token
  const replies=[
    res=>res.writeHead(307,{location:'https://other.invalid/'}).end(apiKey),
    res=>res.writeHead(401,{'www-authenticate':apiKey}).end(apiKey),
    res=>res.writeHead(200,{'content-type':'application/json'}).end(apiKey),
    ...[()=>({type:'error',message:'sensitive'}),()=>({type:'response.failed',response:{error:'sensitive'}}),
      ()=>({type:'response.output_text.delta',delta:apiKey}),()=>({type:'response.output_text.delta',delta:token})].map(event=>
      res=>res.writeHead(200,{'content-type':'text/event-stream'}).end(`data: ${JSON.stringify(event())}\n\n`)),
    res=>res.destroy()
  ]
  const {requests}=await fake(t,(res,n)=>replies[n-1](res))
  await run(async auth=>{
    token=auth.token
    for(const _ of replies){
      const response=await call(auth)
      assert.equal(response.status,502)
      assert.equal(response.text,'{}')
      assert.equal(response.headers.location,undefined)
      assert.equal(response.headers['www-authenticate'],undefined)
    }
  })
  assert.equal(requests.length,replies.length)
})

test('incremental UTF-8 SSE, no parallel requests, no raw errors after first event',async t=>{
  let remote
  const {requests}=await fake(t,res=>{
    remote=res
    const data=Buffer.from(': heartbeat\r\n\r\ndata: {"type":"response.output_text.delta","delta":"ü"}\r\n\r\n')
    const split=data.indexOf('ü')+1
    res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8'})
    res.write(data.subarray(0,split))
    setImmediate(()=>res.write(data.subarray(split)))
  })
  await run(async auth=>{
    const response=await request(auth)
    const chunks=response.iterator()
    const first=await chunks.next()
    assert.match(String(first.value),/"delta":"ü"/)
    assert.equal((await call(auth)).status,429)
    remote.end('data: {"type":"error","message":"sensitive"}\n\n')
    await assert.rejects(chunks.next())
  })
  assert.equal(requests.length,1)
})

test('client disconnect cancels unfinished upstream request',{timeout:5000},async t=>{
  let closed
  await fake(t,res=>{
    closed=once(res,'close')
    res.writeHead(200,{'content-type':'text/event-stream'}).write('data: {"type":"response.created"}\n\n')
  })
  await run(async auth=>{
    const response=await request(auth)
    response.destroy()
    await closed
  })
})

test('callback failure, external cancellation and deadline revoke listener and outstanding calls',{timeout:6000},async t=>{
  let closed
  await fake(t,res=>{
    closed=once(res,'close')
    res.writeHead(200,{'content-type':'text/event-stream'}).write('data: {"type":"response.created"}\n\n')
  })
  for(const mode of ['failure','abort','deadline']){
    const controller=new AbortController()
    let auth,signal,response
    await assert.rejects(withModel({apiKey,signal:controller.signal,timeoutMs:mode==='deadline'?500:3000},async options=>{
      auth=access(options)
      signal=options.signal
      response=await request(auth)
      if(mode==='failure')throw Error(apiKey)
      if(mode==='abort')controller.abort(Error(apiKey))
      else await once(signal,'abort')
    }),/^Error: model$/)
    assert.ok(response)
    assert.equal(signal.aborted,true)
    await closed
    await assert.rejects(request(auth),{code:'ECONNREFUSED'})
  }
})

test('accept lone CR and split CRLF events without splitting multiline JSON at a single newline',async t=>{
  const endings=['\r','\r\n','\n']
  await fake(t,(res,n)=>{
    const newline=endings[n-1]
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.write('data: {"type":"response.completed",'+newline[0])
    setImmediate(()=>res.end(newline.slice(1)+'data: "response":{"status":"completed"}}'+newline+newline))
  })
  await run(async auth=>{
    for(const _ of endings){
      const output=await call(auth)
      assert.equal(output.status,200);assert.match(output.text,/response\.completed/)
    }
  })
})
