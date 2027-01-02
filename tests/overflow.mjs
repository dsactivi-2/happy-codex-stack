import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import {boatService} from '../dashboard/boat.mjs'
import {scheduler} from '../dashboard/queue.mjs'

test('opt-in spillover only after measured pressure, scoped VM, cost limit and cleanup',async t=>{
  const root=fs.mkdtempSync(os.tmpdir()+'/overflow-'),allowed='example/app'
  t.after(()=>{fs.rmSync(root,{recursive:true,force:true});delete process.env.OVERFLOW_PROJECT;delete process.env.JOB_PROJECT})
  let now=1000,boxes=[],calls=[],partial=true,ram=500,at
  const api=async (url,o)=>{
    const path=url.split('/sandboxes')[1],body=o.body&&JSON.parse(o.body)
    calls.push(path)
    if(path==='')boxes=[{id:'bx_abcdef23',state:'ready',labels:body.labels,cost:{dollars:0}}]
    return {ok:true,json:async()=>({sandbox:boxes[0],sandboxes:boxes,pageInfo:{hasMore:partial},promptId:'sent'})}
  }
  const boat=boatService(root,api)
  const params={root,allowed,now:()=>now,sample:()=>({at:at??now,ram,disk:6000,cpus:4,load:1}),run:async()=>({ready:false})}
  const job={repo:allowed,issue:1,id:randomUUID(),cloud:true,base:'f'.repeat(40),text:'Fixture'}
  assert.throws(()=>scheduler(params).enqueue(job))
  assert.throws(()=>boat.overflow(job));assert.equal(calls.length,0)
  await boat({op:'settings',key:randomUUID(),environment:'fixture',max:1,budget:4,minutes:5})
  const q=scheduler({...params,overflow:boat.overflow})
  q.enqueue(job);await q.tick();assert.equal(q.list().jobs[0].state,'waiting')
  now+=61000;await q.tick();assert.equal(q.list().reason,'cloud-limit')
  process.env.JOB_PROJECT=process.env.OVERFLOW_PROJECT=allowed
  at=1;await q.tick();assert.equal(q.list().reason,'unknown')
  at=now;await q.tick();assert.equal(q.list().jobs[0].state,'cloud')
  await boat.tick();assert.ok(!calls.includes(''))
  partial=false;await boat.tick();await boat.tick();assert.equal(calls.filter(p=>p==='').length,1)
  assert.equal(calls.filter(p=>p.endsWith('/prompt')).length,1)
  await assert.rejects(boat({op:'disconnect'}))
  boxes[0].cost.dollars=4;boxes[0].labels.happy_request=randomUUID()
  await boat.tick();assert.ok(!calls.some(p=>p.endsWith('/stop')))
  boxes[0].labels.happy_request=job.id
  await boatService(root,api).tick();assert.ok(calls.at(-1).endsWith('/stop'))
})

test('revoked project cannot send an already queued prompt after restart',async t=>{
  const root=fs.mkdtempSync(os.tmpdir()+'/revoked-'),repo='team/demo'
  t.after(()=>{fs.rmSync(root,{recursive:true,force:true});delete process.env.OVERFLOW_PROJECT;delete process.env.JOB_PROJECT})
  process.env.JOB_PROJECT=process.env.OVERFLOW_PROJECT=repo
  let vm,stops=0,prompts=0
  const api=async(url,o)=>{
    if(url.endsWith('/sandboxes'))vm={id:'bx_abcdef23',state:'ready',cost:{dollars:0},labels:JSON.parse(o.body).labels}
    if(url.endsWith('/stop'))stops++
    if(url.endsWith('/prompt'))prompts++
    return Response.json({sandbox:vm,sandboxes:vm?[vm]:[]})
  }
  const b=boatService(root,api)
  await b({op:'settings',key:randomUUID(),environment:'fixture',max:1,budget:1,minutes:5})
  b.overflow({id:randomUUID(),cloud:true,repo,text:'synthetic',base:'a'.repeat(40)})
  await b.tick();delete process.env.OVERFLOW_PROJECT
  await boatService(root,api).tick();assert.equal(prompts,0);assert.equal(stops,1)
})

test('only a complete listing after expiry releases a missing managed VM and its pending prompt',async t=>{
  const root=fs.mkdtempSync(os.tmpdir()+'/missing-'),id='bx_abcdef23',file=root+'/boat.json'
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  let partial=true
  const api=async(url,o)=>{assert.equal(o.method,'GET');return Response.json({sandboxes:[],pageInfo:{hasMore:partial}})}
  const seed=until=>fs.writeFileSync(file,JSON.stringify({scope:randomUUID(),key:'fake',leases:{[id]:{nonce:randomUUID(),until}},pending:{[id]:{until:Date.now()+30000}}}))
  seed(Date.now()+30000);const current=boatService(root,api);partial=false;await current.tick();await assert.rejects(current({op:'disconnect'}))
  seed(1);const expired=boatService(root,api);partial=true;await expired.tick();await assert.rejects(expired({op:'disconnect'}))
  partial=false;await expired.tick();const state=JSON.parse(fs.readFileSync(file));assert.deepEqual(state.leases,{});assert.deepEqual(state.pending,{})
  await expired({op:'disconnect'})
})
