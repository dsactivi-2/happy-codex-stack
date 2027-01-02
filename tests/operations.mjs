import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import http from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {operations} from '../dashboard/operations.mjs'
import {worker} from '../dashboard/queue.mjs'
import {execute,command} from '../worker/jobs.mjs'

const allowed='example/demo',base='a'.repeat(40),head='b'.repeat(40)
const issue={repo:allowed,op:'issue',issue:23,confirm:true,id:randomUUID()}
const read=async(url,o)=>{
  assert.equal(o.method,'GET');assert.equal(o.redirect,'error')
  assert.equal(new URL(url).origin,'https://api.github.com')
  if(url.endsWith('/issues/23'))return Response.json({number:23,title:'Change title',state:'open',body:'Task'})
  if(url.endsWith('/commits?per_page=1'))return Response.json([{sha:base}])
  assert.fail('Unexpected request')
}
const sample=()=>({at:Date.now(),cpus:4,ram:5200,disk:7000,load:0})
const config=t=>{
  const root=fs.mkdtempSync(os.tmpdir()+'/operations-')
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return {root,allowed,token:'mock',sample,request:read,run:async()=>null,bridge:async()=>({build:true,test:false,paired:null,other:'sensitive'})}
}

test('manual issue → socket → isolated Codex stand-in → test → patch → PR check → at most two corrections',async t=>{
  const cfg=config(t),socket=cfg.root+'/worker.sock',scratch=cfg.root+'/scratch'
  fs.mkdirSync(scratch)
  let runs=0,checks=0
  const fake=async(file,args,options)=>{
    if(file==='git'&&['index-pack','checkout'].includes(args[0]))return
    if(file==='codex'){
      assert.match(options.input,/example\/demo #23/)
      fs.writeFileSync(options.cwd+'/demo','fixture');runs++;return
    }
    if(file==='npm')return command(process.execPath,['-e',`require('node:assert').equal(require('node:fs').readFileSync('demo','utf8'),'fixture')`],options)
    return command(file,args,options)
  }
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/ready')return res.end(JSON.stringify({ready:true,project:allowed}))
    let body='';for await(const c of req)body+=c
    const job=JSON.parse(body)
    assert.deepEqual(Object.keys(job).sort(),['base','issue','repo','text'])
    assert.equal(job.base,runs?head:base)
    const output=await execute(job,{allowed,root:scratch,apiKey:'fake',pack:Buffer.from('PACK'),signal:AbortSignal.timeout(3000),run:fake})
    res.end(JSON.stringify(output))
  }).listen(socket)
  await once(server,'listening');t.after(()=>server.close())
  const inspect=async b=>{checks++;assert.equal(b.number,71);return {head,blocked:true,open:true,complete:true}}
  const app=operations({...cfg,run:(job,signal)=>worker(job,signal,socket),inspect})
  const {action,tick}=app
  await action(issue);await action(issue);await tick()
  const view=await action({op:'status'})
  assert.equal(view.jobs.length,1);assert.equal(view.jobs[0].state,'tested')
  assert.deepEqual(view.links,{build:true,test:false,paired:null})
  assert.ok(!JSON.stringify(view).includes('fixture'))
  const patch=await action({repo:allowed,op:'result',id:issue.id})
  assert.equal(patch.base,base);assert.match(patch.patch,/\+fixture/)
  const pr=await action({repo:allowed,op:'review',number:71});assert.equal(pr.blocked,true)
  const fix={...issue,parent:issue.id,number:71,note:'Fix test',head,id:randomUUID()}
  await assert.rejects(action({...fix,head:base}),/PR erneut/)
  await action(fix);await tick()
  await assert.rejects(action({...fix,id:randomUUID()}),/Korrekturlimit/)
  const second={...fix,parent:fix.id,id:randomUUID()}
  await action(second);await tick()
  await assert.rejects(action({...fix,parent:second.id,id:randomUUID()}),/Korrekturlimit/)
  assert.equal(runs,3);assert.ok(checks>=4);assert.deepEqual(fs.readdirSync(scratch),[])
})
test('block silent starts, project mismatch, cloud without opt-in and closed issues',async t=>{
  let calls=0
  const cfg=config(t),request=async()=>{calls++;return Response.json({number:23,title:'Closed',state:'closed'})}
  const {action}=operations({...cfg,request})
  for(const extra of [{confirm:false},{issue:-1},{repo:'other/project'},{cloud:true},{issue:'all'}])await assert.rejects(action({...issue,...extra}))
  await assert.rejects(operations({...cfg,request,token:''}).action(issue));assert.equal(calls,0)
  await assert.rejects(action(issue));assert.equal(calls,1)
  assert.equal((await action({op:'status'})).jobs.length,0)
})
