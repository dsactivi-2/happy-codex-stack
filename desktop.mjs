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
let uncertainWrite=false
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
    req.setTimeout(12000,()=>req.destroy(Error('timeout'))).on('error',reject).end(JSON.stringify(body))
  }).catch(error=>{
    // A lost mutation response cannot establish whether the daemon committed.
    // Keep reads available for reconciliation, but never retry in this session.
    if(method!=='GET')uncertainWrite=true
    throw error
  })
}
const info=await plugins(call,{op:'list'})
console.log(info.supported?'Plugin-API verfügbar':'Lokaler Happy Agent ohne Plugin-API')
const remote='docker exec -i happy-codex-dashboard-1 node /tmp/desktop-link.mjs'
const ssh=spawn('ssh',['-T',host,process.argv.includes('--sudo')?'sudo -n /opt/happy-codex/happy desktop':remote],{stdio:['pipe','pipe','inherit']})
ssh.on('exit',code=>process.exit(code??1))
console.log(manage?'Plugin-Änderungen erlaubt':'Nur Lesezugriff','· Strg+C zum Trennen')
// Reads may overlap. Don't queue mutations that could execute after a client timeout.
let reading=0,writing=false
async function handle(line){
  let id,data
  try{
    const packet=JSON.parse(line)
    if(!Number.isSafeInteger(packet?.id)||!packet.b)return
    id=packet.id
    const b=packet.b
    const read=b.op==='list'
    if(!manage&&!read)data={error:'Desktop ist im Lesemodus'}
    else if(uncertainWrite&&!read)data={error:'Änderung unbestätigt. Erst Plugin-Status prüfen und SSH neu verbinden.'}
    else if(writing||reading>=4||(!read&&reading))data={error:'Desktop ausgelastet. Bitte erneut versuchen.'}
    else{
      if(read)reading++
      else writing=true
      try{data=await plugins(call,b)}
      finally{if(read)reading--;else writing=false}
    }
  }catch{if(id===undefined)return;data={error:uncertainWrite?'Status prüfen. Änderungen bis zur Neuverbindung gesperrt.':'Desktop-Anfrage abgelehnt'}}
  if(ssh.stdin.writable)ssh.stdin.write(JSON.stringify({id,data})+'\n')
}
ssh.stdin.on('error',()=>ssh.kill())
for await(const line of createInterface({input:ssh.stdout}))void handle(line)
