import {operations} from './operations.mjs'
import {QueueError} from './queue.mjs'
import {boatService,BoatError} from './boat.mjs'
const boat=boatService(process.env.STATE_DIR||'/state')
setInterval(()=>boat.tick().catch(()=>{}),10000).unref()
import http from 'node:http'
import fs from 'node:fs'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {fileURLToPath} from 'node:url'
const nodes=['hub','codex1','codex2','codex3']
const root=process.env.SOCKET_ROOT||'/links'
const file=(process.env.STATE_DIR||'/state')+'/admin.key'
if(!fs.existsSync(file))fs.writeFileSync(file,randomBytes(30).toString('base64url'),{flag:'wx',mode:0o600})
const key=fs.readFileSync(file,'utf8').trim()
if(!/^[\w-]{40}$/.test(key))throw Error('Admin-Schlüssel ungültig')
const assets=new Map(['index.html','app.js','style.css'].map(f=>[f,fs.readFileSync(fileURLToPath(new URL(f,import.meta.url)))]))
function bridge(node,body){
  return new Promise((resolve,reject)=>{
    const req=http.request({socketPath:node==='desktop'?'\0happy-desktop-plugins':root+'/'+node+'/api.sock',path:'/',method:'POST',agent:false},res=>{
      let s=''
      res.setEncoding('utf8')
      res.on('error',reject)
      res.on('data',chunk=>{s+=chunk;if(s.length>3000000)req.destroy(Error('limit'))})
      res.on('end',()=>{try{resolve(JSON.parse(s))}catch{reject(Error('invalid'))}})
    })
    req.setTimeout(34000,()=>req.destroy(Error('Timeout'))).on('error',reject).end(JSON.stringify(body))
  })
}
const telemetryFile=process.env.TELEMETRY_FILE||'/run/secrets/telemetry-read'
const telemetry=fs.existsSync(telemetryFile)?fs.readFileSync(telemetryFile,'utf8').trim():''
const access='/run/secrets/github-read'
const writeAccess='/run/secrets/github-publish'
function requiredChecks(raw){
  try{const names=JSON.parse(raw);return Array.isArray(names)?names:[]}catch{return []}
}
const ops=operations({root:process.env.STATE_DIR||'/state',allowed:process.env.JOB_PROJECT,
  token:fs.existsSync(access)?fs.readFileSync(access,'utf8').trim():'',
  requiredChecks:requiredChecks(process.env.JOB_REQUIRED_CHECKS),
  repoId:Number(process.env.JOB_REPOSITORY_ID),writer:{repo:process.env.PUBLISH_PROJECT,id:Number(process.env.PUBLISH_REPOSITORY_ID),
    token:fs.existsSync(writeAccess)?fs.readFileSync(writeAccess,'utf8').trim():''},
  cloudProject:process.env.OVERFLOW_PROJECT,boat,bridge})
setInterval(()=>ops.tick().catch(()=>console.error('Warteschlange prüfen')),5000).unref()
const allowed=new Set(['account','plugins','pair','messages','new','send','abort','project'])
http.createServer(async(req,res)=>{
  const json=(status,value)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(value))
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
  try{
    const asset=req.url.slice('/control/'.length)||'index.html'
    if(req.method==='GET'&&req.url.startsWith('/control/')&&assets.has(asset)){
      res.setHeader('content-type',({'index.html':'text/html','style.css':'text/css','app.js':'text/javascript'})[asset]+'; charset=utf-8')
      return res.end(assets.get(asset))
    }
    if(req.method==='GET'&&req.url==='/control/telemetry'){
      if(!/^[a-zA-Z0-9_-]{40,128}$/.test(telemetry)||telemetry===key)return json(404,{})
      const expected=Buffer.from('Bearer '+telemetry),provided=Buffer.from(req.headers.authorization||'')
      if(expected.length!==provided.length||!timingSafeEqual(expected,provided))return json(401,{})
      return json(200,await ops.action({op:'telemetry'}))
    }
    if(req.url!=='/control/api'||req.method!=='POST')return json(404,{})
    const supplied=Buffer.from(req.headers.authorization||'')
    const expected=Buffer.from('Bearer '+key)
    if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return json(401,{error:'Zugangsschlüssel prüfen'})
    if(req.headers['content-type']!=='application/json')return json(415,{})
    let s=''
    for await(const chunk of req.setEncoding('utf8')){s+=chunk;if(s.length>65536)return json(413,{})}
    const b=JSON.parse(s)
    if(b.action==='operations'){
      try{return json(200,await ops.action(b))}
      catch(e){return json(400,{error:e instanceof QueueError?e.message:'Betriebsstatus oder Projektzugang prüfen'})}
    }
    if(b.action==='boat'){
      try{return json(200,await boat(b))}
      catch(e){return json(400,{error:e instanceof BoatError?e.message:'Boat nicht erreichbar. Vor erneutem Start Status prüfen.'})}
    }
    if(b.action==='state'){
      const info=await Promise.all(nodes.map(async n=>[n,await bridge(n,b).catch(()=>({error:'Offline'}))]))
      return json(200,Object.fromEntries(info))
    }
    if(b.action==='plugins'&&b.node==='desktop'){
      const result=await bridge('desktop',b).catch(()=>({error:'Desktop getrennt. Auf dem PC node desktop.mjs benutzer@server starten.'}))
      return json(result.error?400:200,result)
    }
    if(!allowed.has(b.action)||!nodes.includes(b.node))return json(400,{error:'Ungültige Aktion'})
    const data=await bridge(b.node,b)
    return json(data.error?400:200,data)
  }catch{return json(502,{error:'Verbindung zum Agenten fehlgeschlagen'})}
}).listen(Number(process.env.PORT||8080),process.env.BIND||'0.0.0.0')
