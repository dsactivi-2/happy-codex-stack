import {execute,reap,project} from './jobs.mjs'
import http from 'node:http'
import fs from 'node:fs'
const socket='/control/jobs.sock',root='/scratch',owner={uid:10001,gid:10001}
const profile=process.env.JOB_TEST||'npm'
// Compose bind mounts can ignore a requested secret mode. Fail closed before any child starts.
const secret=fs.lstatSync('/run/secrets/codex-key')
if(!secret.isFile()||secret.uid!==0||(secret.mode&0o077)!==0)throw Error('Modellzugang nur für den Supervisor lesbar einrichten')
process.setgroups([])
const allowed=process.env.JOB_PROJECT,apiKey=fs.readFileSync('/run/secrets/codex-key','utf8').trim()
if(!project(allowed)||!apiKey||!['npm','node','script'].includes(profile))throw Error('Worker-Konfiguration fehlt')
reap(root)
fs.rmSync(socket,{force:true})
let active
const server=http.createServer(async(req,res)=>{
  const reply=(status,obj)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(obj))
  if(req.method==='GET'&&req.url==='/ready')return reply(200,{ready:!active,project:allowed})
  if(req.method!=='POST'||req.url!=='/run'||active)return reply(409,{})
  const controller=new AbortController()
  active=controller
  res.on('close',()=>controller.abort())
  try{
    const chunks=[];let size=0
    for await(const chunk of req){size+=chunk.length;if(size>25*1024*1024)throw Error();chunks.push(chunk)}
    const all=Buffer.concat(chunks),pos=all.indexOf(10)
    if(pos<1||pos>1800000)throw Error()
    const raw=all.subarray(0,pos).toString(),pack=all.subarray(pos+1)
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(1200000)])
    const result=await execute(JSON.parse(raw),{root,allowed,signal,apiKey,pack,owner,profile})
    reply(200,result)
  }catch{reply(400,{error:'job failed'})}
  finally{active=null}
})
server.listen(socket,()=>{fs.chownSync(socket,1000,1000);fs.chmodSync(socket,0o600)})
process.on('SIGTERM',()=>{active?.abort();server.close()})
