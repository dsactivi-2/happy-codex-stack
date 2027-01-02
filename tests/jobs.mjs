import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import {scheduler} from '../dashboard/queue.mjs'
import {isolated,reap,execute,command} from '../worker/jobs.mjs'

const dir=t=>{const root=fs.mkdtempSync(os.tmpdir()+'/jobs-');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root}
const allowed='example/repo'
const create=(issue=1)=>({id:randomUUID(),repo:allowed,issue,base:'a'.repeat(40),text:'Fix selected issue'})
const stats=()=>({at:Date.now(),cpus:4,ram:6000,load:0,disk:60000})
const ready={ready:true,project:allowed}
const result=job=>({base:job.base,tested:true,patch:'diff'})

test('no existing directory, link target or spoofed orphan is removed',async t=>{
  const root=dir(t),existing=dir(t)
  fs.writeFileSync(existing+'/data','keep')
  fs.symlinkSync(existing,root+'/task-'+randomUUID())
  fs.mkdirSync(root+'/task-'+randomUUID())
  const orphan='task-'+randomUUID();fs.mkdirSync(root+'/'+orphan);fs.writeFileSync(root+'/'+orphan+'/.owner',orphan)
  reap(root);assert.equal(fs.readdirSync(root).length,2)
  for(const fail of [true,false]){
    const task=isolated(root,async cwd=>{fs.symlinkSync(existing,cwd+'/link');if(fail)throw Error('fixture')})
    if(fail)await assert.rejects(task);else await task
    assert.equal(fs.readdirSync(root).length,2);assert.equal(fs.readFileSync(existing+'/data','utf8'),'keep')
  }
})
test('kill command group on cancellation and remove workdir',async t=>{
  const root=dir(t),c=new AbortController()
  const execution=isolated(root,cwd=>command(process.execPath,['-e','setInterval(()=>{},1000)'],{cwd,env:{},signal:c.signal}))
  setTimeout(()=>c.abort(),50);await assert.rejects(execution);assert.deepEqual(fs.readdirSync(root),[])
})
test('synthetic git repository, actual diff and test gate, credential separation',async t=>{
  const root=dir(t),signal=new AbortController().signal
  for(const failure of [false,true]){
    const run=async(file,args,opts)=>{
      if(args[0]==='index-pack')return
      assert.equal(opts.env.GIT_CONFIG_VALUE_0,undefined)
      if(args[0]==='checkout')return
      if(file==='codex'){assert.equal(opts.env.CODEX_API_KEY,undefined);assert.ok(opts.env.HAPPY_BROKER_TOKEN);assert.ok(!JSON.stringify([opts.env,args,opts.input]).includes('fixture'));fs.writeFileSync(opts.cwd+'/result.txt','example');return}
      assert.equal(opts.env.CODEX_API_KEY,undefined)
      if(file==='npm')return command(process.execPath,['-e',`process.exit(${Number(failure)})`],opts)
      return command(file,args,opts)
    }
    const promise=execute(create(),{root,allowed,signal,apiKey:'fixture',pack:Buffer.from('PACK'),run})
    if(failure)await assert.rejects(promise);else assert.match((await promise).patch,/\+example/)
    assert.deepEqual(fs.readdirSync(root),[])
  }
})
test('FIFO, duplicate protection, atomic queue backpressure, cancellation and persistence',async t=>{
  const root=dir(t),first=create(),seen=[]
  let release
  const run=async(j,signal)=>{
    if(!j)return ready
    seen.push(j.issue)
    if(j.issue===1)await new Promise((resolve,reject)=>{release=resolve;signal.addEventListener('abort',reject)})
    return result(j)
  }
  const params={root,allowed,sample:stats,run}
  let q=scheduler(params)
  q.enqueue(first);q.enqueue(first)
  assert.throws(()=>q.enqueue({...first,text:'changed'}));assert.throws(()=>q.enqueue(create()))
  for(let i=2;i<=10;i++)q.enqueue(create(i))
  assert.throws(()=>q.enqueue(create(11)),/voll/)
  const tick=q.tick();await q.tick();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(seen,[1]);assert.ok(release)
  q.cancel(first.id);await tick;assert.equal(q.list().jobs[0].state,'cancelled')
  q=scheduler(params);await q.tick();assert.deepEqual(seen,[1,2])
  const j=q.list().jobs[1];assert.equal(q.result(j.id).patch,'diff');assert.equal(j.patch,undefined)
  assert.ok(!JSON.stringify(q.list()).includes('Fix selected'))
})

test('unknown state, bad readiness, old jobs, interrupted dispatch and cancelled readiness',async t=>{
  let sample=null,now=1000,calls=0,ack
  const root=dir(t),j=create(),q=scheduler({root,allowed,now:()=>now,sample:()=>sample,run:async task=>{
    if(task)calls++
    return new Promise(resolve=>ack=resolve)
  }})
  q.enqueue(j);await q.tick();assert.equal(q.list().reason,'unknown')
  sample={...stats(),at:now};const waiting=q.tick();q.cancel(j.id);ack(ready);await waiting;assert.equal(calls,0)
  q.enqueue(create(2));now+=3600001;await q.tick();assert.equal(q.list().jobs[1].state,'expired')
  const file=root+'/operations.json'
  const list=JSON.parse(fs.readFileSync(file));list[0].state='running';fs.writeFileSync(file,JSON.stringify(list))
  assert.equal(scheduler({root,allowed,sample:stats}).list().jobs[0].state,'uncertain')
})

test('spillover can serve a second job while local work remains single-flight',async t=>{
  const root=dir(t),first=create(),second={...create(2),cloud:true}
  let now=1000,load=1,local=0,release
  const transferred=[]
  const q=scheduler({root,allowed,now:()=>now,sample:()=>({...stats(),load,at:now}),
    run:async j=>{if(!j)return ready;local++;await new Promise(resolve=>release=resolve);return result(j)},
    overflow:async j=>transferred.push(j.issue)})
  q.enqueue(first);q.enqueue(second)
  const active=q.tick();await new Promise(resolve=>setImmediate(resolve))
  await q.tick();assert.equal(q.list().reason,'busy');assert.equal(local,1)
  now+=61000;load=4;await q.tick();assert.deepEqual(transferred,[2]);assert.equal(local,1)
  release();await active;assert.deepEqual(q.list().jobs.map(j=>j.state),['tested','cloud'])
})

test('reject test failure, wrong base, oversized patch and disabled worker',async t=>{
  for(const response of [null,{tested:false},{tested:true,base:'wrong',patch:'x'},{tested:true,base:'a'.repeat(40),patch:'x'.repeat(262145)}]){
    const root=dir(t),j=create(),q=scheduler({root,allowed,sample:stats,run:async task=>task?response:response===null?null:ready})
    q.enqueue(j);await q.tick();assert.equal(q.list().jobs[0].state,response===null?'waiting':'failed');assert.throws(()=>q.result(j.id))
  }
})

test('synthetic model credential or temporary broker access cannot be handed off by the CLI',async t=>{
  const root=dir(t),signal=AbortSignal.timeout(5000),apiKey='simulated-only-access'
  for(const kind of ['prompt','short','encoded']){
    let calls=0
    const run=async(file,args,opts)=>{
      if(args[0]==='index-pack'||args[0]==='checkout')return
      if(file==='codex'){
        calls++;assert.ok(!JSON.stringify([opts.env,opts.input,args]).includes(apiKey))
        fs.writeFileSync(opts.cwd+'/result.txt',kind==='short'?opts.env.HAPPY_BROKER_TOKEN:Buffer.from(apiKey).toString('base64'));return
      }
      if(file==='npm')assert.fail('must reject before tests')
      return command(file,args,opts)
    }
    const job=create();if(kind==='prompt')job.text+=apiKey
    await assert.rejects(async()=>execute(job,{root,allowed,signal,apiKey,pack:Buffer.from('PACK'),run}),/input|patch/)
    assert.equal(calls,kind==='prompt'?0:1);assert.deepEqual(fs.readdirSync(root),[])
  }
})

test('bounded credential scanning preserves suffix detection on long hyphenated names',async()=>{
  const {sensitive}=await import('../dashboard/safety.mjs')
  const label='a-'.repeat(8000)
  const start=performance.now()
  assert.equal(sensitive(label+'description'),false)
  for(const suffix of ['token','api-key','api_key','password','secret'])assert.equal(sensitive(label+suffix+'=synthetic-test-value'),true)
  assert.ok(performance.now()-start<500,'unexpected rescanning of the same prefix')
})
