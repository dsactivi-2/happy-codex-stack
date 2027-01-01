#!/usr/bin/env node
import {pairing} from '/opt/pair.mjs'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { hostname } from 'node:os'
const dir = process.env.HOME+'/.happy/agent/'
function request(path, body, method = body === undefined ? 'GET' : 'POST') {
  const token = readFileSync(dir+'token','utf8').trim()
  const data = body == null ? undefined : JSON.stringify(body)
  return new Promise((resolve,reject)=>{
    const req=http.request({socketPath:dir+'server.sock',path:'/v0/'+path,method,
      headers:{Authorization:'Bearer '+token,...(data?{'Content-Type':'application/json'}:{})}},
      res=>{
        let s=''
        res.setEncoding('utf8')
        res.on('data',chunk=>s+=chunk)
        res.on('end',()=>{
          try {
            const r=JSON.parse(s)
            if(res.statusCode>=400) throw Error(path+' HTTP '+res.statusCode+' '+(r.error?.message||r.message||r.code||''))
            resolve(r)
          }catch(e){reject(e)}
        })
      })
    req.setTimeout(45000,()=>req.destroy(Error('Zeitüberschreitung')))
    req.on('error',reject)
    req.end(data)
  })
}
try {
  const [cmd,...args]=process.argv.slice(2)
  const endpoint='integrations/happy'
  if(cmd==='pair'||cmd==='status'){
    const i=cmd==='pair'?await pairing(request)():(await request(endpoint)).integration
    console.log(hostname(),i.status,i.error?.code||'')
    if(cmd==='pair'&&i.authorization?.data)
      execFileSync('qrencode',['-t','ANSIUTF8'],{input:i.authorization.data,stdio:['pipe','inherit','inherit']})
  }else if(cmd==='new'){
    const {project}=await request('projects',{path:'/workspace'})
    const {agent}=await request('agents',{workspaceId:project.id,title:args.join(' ')||hostname()})
    console.log(agent.title,agent.id)
  }else if(cmd==='models'){
    const {config}=await request('config')
    for(const [id,p] of Object.entries(config.providers)) console.log(id,p.models?.map(m=>m.id).join(' '))
  }else throw Error('manage pair | status | new [Titel] | models')
}catch(e){console.error(e.message);process.exitCode=1}
