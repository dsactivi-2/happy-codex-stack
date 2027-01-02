import fs from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'

const vendors={
  openrouter:{name:'OpenRouter',base:'https://openrouter.ai/api/v1',env:'OPENROUTER_API_KEY'},
  mistral:{name:'Mistral',base:'https://api.mistral.ai/v1',env:'MISTRAL_API_KEY'}
}
function check(ok,code='invalid_request'){if(!ok)throw Error(code)}
function validModel(model){
  return typeof model==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,160}$/.test(model)
}
function secret(s){check(typeof s==='string'&&/^[!-~]{8,4096}$/.test(s),'invalid_key');return s}
export function accounts({home,call,role,restart,request=fetch}){
  const file=home+'/.happy-gateways.json'
  const read=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{}
  let flow,busy=false
  function configure(){
    const stored=read()
    let config=''
    for(const [id,v] of Object.entries(vendors)){
      if(!stored[id])continue
      const {model,key}=stored[id]
      check(validModel(model))
      process.env[v.env]=secret(key)
      config+='\n[providers.'+id+']\ntype = "openai_compatible"\nenabled = true\nname = "'+v.name+'"\nbase_url = "'+v.base+'"\napi_key_env = "'+v.env+'"\nmodels = ["'+model+'"]\n'
      if(id==='openrouter')config+='reasoning_field = "reasoning"\n'
    }
    return config
  }
  async function vendor(url,options={}){
    const response=await request(url,{...options,redirect:'error',signal:AbortSignal.timeout(9000)})
    check(response.ok,'provider_rejected')
    return response.json()
  }
  async function native(id,b){
    const path='providers/'+id+'/sign-in'
    let result
    if(b.op==='status')result=await call(path)
    else if(b.op==='start')result=await call(path,{method:id==='codex'?'device':'browser'})
    else if(b.op==='cancel')result=await call(path+'/cancel',{})
    else if(b.op==='code'&&id==='claude'){
      check(typeof b.code==='string'&&b.code.trim()&&b.code.length<=2048)
      result=await call(path+'/code',{code:b.code.trim()})
    }else throw Error('invalid_request')
    const {installed,operation,account}=result.providerSignIn
    const auth=operation?.authorization
    const data={installed,linked:!!account,status:operation?.status||'idle'}
    if(auth&&['running','waiting'].includes(data.status)){
      const url=new URL(auth.url)
      const hosts=id==='codex'?['openai.com','chatgpt.com']:['anthropic.com','claude.ai','claude.com']
      check(url.protocol==='https:'&&hosts.some(h=>url.hostname===h||url.hostname.endsWith('.'+h)),'invalid_login_url')
      Object.assign(data,{url:url.href,userCode:auth.userCode,acceptsCode:auth.acceptsCode})
    }
    return data
  }
  async function action(b){
    const id=b.provider
    if(id==='codex'||id==='claude')return native(id,b)
    check(role==='hub'&&Object.hasOwn(vendors,id))
    const v=vendors[id],stored=read()
    if(b.op==='status')return {linked:!!stored[id],model:stored[id]?.model}
    if(b.op==='start'&&id==='openrouter'){
      const verifier=randomBytes(48).toString('base64url')
      flow={verifier,expires:Date.now()+600000}
      const challenge=createHash('sha256').update(verifier).digest('base64url')
      return {url:'https://openrouter.ai/auth?code_challenge='+challenge+'&code_challenge_method=S256&key_label=Happy%20Hub',acceptsCode:true}
    }
    check(b.confirm===true)
    let update
    if(b.op!=='remove'){
      check(validModel(b.model),'invalid_model')
      let key
      if(b.op==='code'&&id==='openrouter'){
        check(flow&&flow.expires>Date.now(),'login_expired')
        // Validate against the public catalog before creating a real key.
        const catalog=await vendor(v.base+'/models')
        check(catalog.data?.some(m=>m.id===b.model),'invalid_model')
        const verifier=flow.verifier
        const data=await vendor(v.base+'/auth/keys',{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({code:secret(b.code),code_verifier:verifier,code_challenge_method:'S256'})})
        key=secret(data.key)
        flow=undefined
      }else{
        check(b.op==='save')
        key=secret(b.secret||stored[id]?.key)
        const headers={authorization:'Bearer '+key}
        if(id==='openrouter')await vendor(v.base+'/key',{headers})
        const result=await vendor(v.base+'/models',{headers})
        check(result.data?.some(m=>m.id===b.model),'invalid_model')
      }
      update={key,model:b.model}
    }
    // One bridge process per hub volume. Merge synchronously after all network I/O.
    const latest=read()
    if(update)latest[id]=update
    else delete latest[id]
    const temp=file+'.'+randomBytes(12).toString('hex')
    try{
      fs.writeFileSync(temp,JSON.stringify(latest),{mode:0o600,flag:'wx'})
      fs.renameSync(temp,file)
    }finally{fs.rmSync(temp,{force:true})}
    restart()
    return {restart:true}
  }
  return {configure,async handle(b){
    if(b.op==='status')return action(b)
    check(!busy,'request_busy')
    busy=true
    try{return await action(b)}finally{busy=false}
  }}
}
