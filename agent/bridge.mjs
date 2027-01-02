// Only a per-node Unix socket is shared with the management service.
import {pairing} from './pair.mjs'
import {accounts} from './accounts.mjs'
import {plugins} from './plugins.mjs'
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
const home = process.env.HOME
const dir = home+'/.happy/agent/'
const socketPath = dir+'server.sock'
const bridge = process.env.BRIDGE_DIR || '/bridge'
const role = process.env.ROLE || 'agent'
const runnerIds = ['build','test']
const read = p => fs.readFileSync(p,'utf8').trim()
const wait = ms=>new Promise(r=>setTimeout(r,ms))
const command = args => {
  const child=spawn('happy-agent',args,{stdio:'inherit'})
  for(const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>child.kill(signal))
  child.on('exit',code=>process.exit(code??1))
}
const freshPair=pairing(call)
const login=accounts({home,call,role,restart:()=>setTimeout(()=>process.kill(process.pid,'SIGTERM'),700)})
if(role==='runner'){
  while(!fs.existsSync('/join/token')) await wait(1000)
  command(['runner','--endpoint','unix:/join/link.sock','--token-file','/join/token'])
} else {
  if(role==='hub'){
    // Separate private mount per runner. Only forward the runner upgrade route.
    let config='[settings]\nhappy_integration = true\n[runners]\ndefault = "local"\n'
    for(const id of runnerIds){
      const path=(process.env.BRIDGE_ONLY?bridge+'/join-':'/join-')+id
      if(!fs.existsSync(path+'/token')){
        fs.writeFileSync(path+'/tmp',randomBytes(32).toString('base64url'),{mode:0o600})
        fs.renameSync(path+'/tmp',path+'/token')
      }
      const token=read(path+'/token')
      if(!/^[\w-]{43}$/.test(token)) throw Error('Runner-Token ungültig')
      config+='[runners.'+id+']\nname = "'+id+'"\ntoken = "'+token+'"\nsync_skills = false\n'
      const link=http.createServer((req,res)=>res.writeHead(403).end())
      link.on('upgrade',(req,client,head)=>{
        if(req.method!=='GET'||req.url!=='/v0/runners/connect'||req.headers.authorization!=='Bearer '+token) return client.destroy()
        const target=net.connect(socketPath)
        target.on('error',()=>client.destroy())
        client.on('error',()=>target.destroy())
        target.on('close',()=>client.destroy())
        client.on('close',()=>target.destroy())
        target.write('GET /v0/runners/connect HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: '+req.headers['sec-websocket-key']+'\r\nAuthorization: Bearer '+token+'\r\n\r\n')
        target.write(head)
        target.pipe(client).pipe(target)
      })
      fs.rmSync(path+'/link.sock',{force:true})
      link.listen(path+'/link.sock')
    }
    fs.writeFileSync(home+'/happy/config/happy.toml',config+login.configure(),{mode:0o600})
  }
  if(!process.env.BRIDGE_ONLY) command(['run'])
  startBridge()
}
function call(path,body,method=body===undefined?'GET':'POST'){
  const data=body==null?undefined:JSON.stringify(body)
  return new Promise((resolve,reject)=>{
    const req=http.request({socketPath,path:'/v0/'+path,method,
      headers:{authorization:'Bearer '+read(dir+'token'),...(data?{'content-type':'application/json'}:{})}},res=>{
      let raw=''
      res.setEncoding('utf8')
      res.on('data',c=>{raw+=c;if(raw.length>16000000)req.destroy(Error('Antwort zu groß'))})
      res.on('error',reject)
      res.on('end',()=>{
        try{
          const result=JSON.parse(raw)
          if(res.statusCode>=400) return reject(Error(result.code||'HTTP '+res.statusCode))
          resolve(result)
        }catch(e){reject(e)}
      })
    })
    req.setTimeout(14000,()=>req.destroy(Error('Timeout'))).on('error',reject).end(data)
  })
}
function metrics(){
  try{
    const mb=p=>Math.round(Number(read('/sys/fs/cgroup/memory.'+p))/1048576)
    return {used:mb('current'),limit:mb('max')}
  }catch{return null}
}
async function catalog(){
  const {config}=await call('config')
  const modes=[]
  for(const [providerId,p] of Object.entries(config.providers)){
    if(!p.enabled||p.hidden) continue
    for(const m of p.models||[]){
      const info=config.models[m.id]
      if(!m.enabled||!info) continue
      if(m.hidden)continue
      if(p.type==='codex'){
        if(!m.id.startsWith(role==='hub'?'openai/':'codex-cli/'))continue
      }else if(p.type!=='claude'&&!(role==='hub'&&['openrouter','mistral'].includes(providerId)))continue
      modes.push({providerId,modelId:m.id,effort:info.defaultEffort||info.efforts?.[0]||null,serviceTier:null,permissionMode:'auto'})
    }
  }
  return modes
}
function valid(x){if(!x)throw Error('Ungültige Eingabe')}
// Use the same unambiguous inventory for status, visual selection and dispatch.
function inventory(rows){
  return runnerIds.map(id=>{
    const matches=Array.isArray(rows)?rows.filter(r=>r?.id===id):[]
    const runner=matches.length===1?matches[0]:null
    if(!['connected','disconnected'].includes(runner?.status))return {id,status:'unknown'}
    return {id,status:runner.status,host:runner.machine?.hostname,platform:runner.machine?.platform}
  })
}
async function action(b){
  if(b.action==='runners'||b.action==='connections'){
    valid(role==='hub')
    // Do not consult the workspace, catalog, login file or message APIs here.
    const [list,pair]=await Promise.all([
      call('runners').catch(()=>null),
      b.action==='connections'?call('integrations/happy').catch(()=>null):null
    ])
    const result={}
    for(const {id,status} of inventory(list?.runners)){
      result[id]=status==='connected'?true:status==='disconnected'?false:null
    }
    if(b.action==='connections'){
      const state=pair?.integration?.status
      result.paired=state==='connected'?true:['disconnected','unpaired','pending','disabled','stopped'].includes(state)?false:null
    }
    return result
  }
  if(b.action==='account')return login.handle(b)
  if(b.action==='plugins')return plugins(call,b)
  if(b.action==='state'){
    const [{integration},{workspaces},{runners},modes]=await Promise.all([call('integrations/happy'),call('workspaces'),call('runners'),catalog()])
    return {status:integration.status,memory:metrics(),login:await login.handle({provider:'codex',op:'status'}).then(s=>s.linked).catch(()=>fs.existsSync(home+'/.codex/auth.json')),modes,
      runners:role==='hub'?inventory(runners):[],
      projects:workspaces.filter(w=>w.status==='active'&&!w.botId).map(w=>({
        id:w.id,name:w.name,runner:w.compute?.runnerId,init:w.initialization?.status,
        sessions:(w.agents||[]).filter(a=>!a.archivedAt&&a.userVisible).map(({id,title,status})=>({id,title,status}))
      }))}
  }
  if(b.action==='pair'){
    const i=await freshPair()
    return {status:i.status,remaining:i.authorization?.expiresAt-Date.now(),qr:!i.configured&&i.authorization?.data?execFileSync('qrencode',['-t','PNG','-s','6','-o','-'],{input:i.authorization.data}).toString('base64'):null}
  }
  if(b.action==='project'){
    valid(!b.runner||(role==='hub'&&runnerIds.includes(b.runner)))
    if(b.runner)valid((await action({action:'runners'}))[b.runner]===true)
    const place=b.runner?{runnerId:b.runner}:{}
    if(b.repo){
      valid(typeof b.repo==='string'&&/^[\w-]{1,39}\/[\w.-]{1,100}$/.test(b.repo)&&!b.repo.includes('..')&&!b.repo.endsWith('/.'))
      const {project}=await call('projects/clone',{...place,name:b.repo.split('/')[1],source:{kind:'github',repository:b.repo}})
      return {id:project.id}
    }
    const {project}=await call('projects',{...place,path:'/workspace'})
    return {id:project.id}
  }
  valid(typeof b.id==='string'&&/^[a-z][a-z0-9]{1,95}$/.test(b.id))
  if(b.action==='new'){
    valid(typeof b.title==='string'&&b.title.trim()&&b.title.length<=100)
    const {agent}=await call('agents',{workspaceId:b.id,title:b.title.trim()})
    return {id:agent.id}
  }
  const url='agents/'+b.id+'/'
  if(b.action==='messages'){
    const {runs}=await call(url+'messages?limit=25&omitToolData=true')
    return {messages:runs.flatMap(r=>r.messages.map(m=>({role:m.role,text:(m.content||[]).filter(c=>c.type==='text').map(c=>c.text).join('\n').slice(0,12000)}))).filter(m=>m.text).slice(-40)}
  }
  if(b.action==='send'){
    valid(typeof b.text==='string'&&b.text.trim()&&b.text.length<=12000)
    const mode=(await catalog()).find(m=>m.modelId===b.model&&m.providerId===b.provider)
    valid(mode)
    await call(url+'send',{text:b.text,delivery:'queue',profile:null,mode})
    return {ok:true}
  }
  if(b.action==='abort'){await call(url+'abort',{});return {ok:true}}
  throw Error('Unbekannte Aktion')
}
function startBridge(){
  const sock=bridge+'/api.sock'
  fs.rmSync(sock,{force:true})
  http.createServer(async(req,res)=>{
    try{
      let raw=''
      for await(const chunk of req.setEncoding('utf8')){raw+=chunk;if(raw.length>65536) throw Error('Zu groß')}
      res.end(JSON.stringify(await action(JSON.parse(raw))))
    }catch(e){
      res.writeHead(400).end(JSON.stringify({error:/^[a-z_]+$/.test(e.message)?e.message:'Anfrage abgelehnt oder Daemon noch nicht bereit'}))
    }
  }).listen(sock)
}
