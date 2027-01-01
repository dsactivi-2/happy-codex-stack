// Run on the computer running Happy Desktop. No raw daemon requests cross SSH.
import {spawn} from 'node:child_process'
import {homedir} from 'node:os'
import {readFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import http from 'node:http'
import {plugins} from './agent/plugins.mjs'
const host=process.argv[2]
if(!host||!/^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/.test(host))throw Error('node desktop.mjs benutzer@server [--manage]')
const dir=homedir()+'/.happy/agent/'
const socketPath=dir+'server.sock'
const manage=process.argv.includes('--manage')
function call(path,body,method=body?'POST':'GET'){
  return new Promise((resolve,reject)=>{
    const req=http.request({socketPath,path:'/v0/'+path,method,headers:{
      authorization:'Bearer '+readFileSync(dir+'token','utf8').trim(),
      'content-type':'application/json'}},res=>{
        let raw=''
        res.setEncoding('utf8')
        res.on('data',chunk=>{raw+=chunk})
        res.on('error',reject)
        res.on('end',()=>{
          try{
            const data=JSON.parse(raw)
            if(res.statusCode>=400)reject(Error(data.code))
            else resolve(data)
          }catch(e){reject(e)}
        })
      })
    req.setTimeout(12000,()=>req.destroy()).on('error',reject).end(JSON.stringify(body))
  })
}
const info=await plugins(call,{op:'list'})
console.log(info.supported?'Plugin-API verfügbar':'Lokaler Happy Agent ohne Plugin-API')
const remote='docker exec -i happy-codex-dashboard-1 node /tmp/desktop-link.mjs'
const ssh=spawn('ssh',['-T',host,process.argv.includes('--sudo')?'sudo -n /opt/happy-codex/happy desktop':remote],{stdio:['pipe','pipe','inherit']})
ssh.on('exit',code=>process.exit(code??1))
console.log(manage?'Plugin-Änderungen erlaubt':'Nur Lesezugriff','· Strg+C zum Trennen')
for await(const line of createInterface({input:ssh.stdout})){
  let id,data
  try{
    const packet=JSON.parse(line)
    if(!Number.isSafeInteger(packet?.id)||!packet.b)continue
    id=packet.id
    const b=packet.b
    if(!manage&&b.op!=='list')data={error:'Desktop ist im Lesemodus'}
    else data=await plugins(call,b)
  }catch{if(id===undefined)continue;data={error:'Desktop-Anfrage abgelehnt'}}
  ssh.stdin.write(JSON.stringify({id,data})+'\n')
}
