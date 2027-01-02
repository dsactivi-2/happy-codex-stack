import {app,full} from './graphify-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {operations} from '../dashboard/operations.mjs'
import {publish} from '../dashboard/publish.mjs'
import {sourcePack} from '../dashboard/source.mjs'
import {execute,command} from '../worker/jobs.mjs'

const repo='example/demo',repoId=52,project={full_name:repo,id:repoId,default_branch:'main',archived:false,disabled:false}
const item=(number,extra={})=>({number,title:`Fix symbol ${number}`,body:null,state:'open',updated_at:'2026-12-01T00:00:00Z',
  repository_url:'https://api.github.com/repos/'+repo,labels:[],locked:false,assignees:[],author_association:'OWNER',
  issue_dependencies_summary:{blocked_by:0,total_blocked_by:0},...extra})
const start={op:'start',confirm:true,publish:true,repo}
function setup(t){
  const root=fs.mkdtempSync(os.tmpdir()+'/cycle-'),transport=root+'/remote.git',scratch=root+'/scratch'
  fs.mkdirSync(scratch);fs.mkdirSync(root+'/src')
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd:root,env:{PATH:'/usr/bin:/bin',HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'}}).toString().trim()
  git('init','--bare','-b','main','-q',transport);git('init','-b','main','-q');fs.writeFileSync(root+'/src/index.js','// old\n')
  git('add','src');git('commit','-qm','initial');git('push','-q',transport,'main')
  const remote=(...args)=>git('--git-dir='+transport,...args),base=remote('rev-parse','main')
  const ctx={now:100000,issues:[item(1)],pr:null,base,remote,runs:[],posts:0,reads:0,blocked:false,conclusion:'failure',ready:true}
  const head=()=>remote('rev-parse',ctx.pr)
  const pull=()=>({number:300,title:'Issue #1',body:'Closes #1',state:'open',merged:false,base:{repo:project,ref:'main'},head:{repo:project,ref:ctx.pr,sha:head()}})
  const analysis=()=>({id:1,name:'Graphify',head_sha:head(),app,status:'completed',conclusion:'success',output:ctx.report?.(head())||full(head())})
  const request=async(url,opts)=>{
    const {origin,pathname}=new URL(url);assert.equal(origin,'https://api.github.com');assert.equal(opts.redirect,'error')
    const resource=pathname.slice(('/repos/'+repo).length)
    if(pathname==='/graphql'){
      const {query}=JSON.parse(opts.body);assert.match(query,/^query /)
      const empty={nodes:[],totalCount:0,pageInfo:{hasNextPage:false,endCursor:null}}
      return Response.json({data:{repository:{nameWithOwner:repo,pullRequest:{number:300,state:'OPEN',isDraft:false,headRefOid:head(),
        closingIssuesReferences:{...empty,nodes:[{number:1,repository:{nameWithOwner:repo}}],totalCount:1},
        pending:empty,reviewRequests:empty,reviewDecision:null,latestOpinionatedReviews:empty,reviewThreads:empty}}}})
    }
    assert.ok(pathname.startsWith('/repos/'+repo))
    if(opts.method==='POST'){
      assert.equal(opts.headers.Authorization,'Bearer fixture-write');assert.equal(resource,'/pulls');ctx.posts++
      ctx.pr=JSON.parse(opts.body).head
      if(ctx.lost)throw Error('lost reply')
      return Response.json(pull(),{status:201})
    }
    assert.equal(opts.method,'GET');ctx.reads++
    if(resource==='')return Response.json(ctx.replaced?{...project,id:53}:{...project,full_name:repo.toUpperCase()})
    if(resource==='/issues'){
      if(ctx.blocked)throw Error('pause')
      return Response.json([...ctx.issues,...(ctx.pr?[item(300,{pull_request:{}})]:[])])
    }
    if(/^\/issues\/\d+$/.test(resource))return Response.json(ctx.predecessor||{},{status:ctx.predecessor?200:404})
    if(resource==='/pulls')return Response.json(ctx.pr?[pull()]:[])
    if(resource==='/commits')return Response.json([{sha:ctx.tip||base}])
    if(resource==='/git/ref/heads/main')return Response.json({ref:'refs/heads/main',object:{sha:base,type:'commit'}})
    if(resource==='/pulls/300')return Response.json(pull())
    if(resource.endsWith('/check-runs')){
      const checks=ctx.checks||{Test:ctx.conclusion}
      const check_runs=[analysis(),...Object.entries(checks).map(([name,conclusion],i)=>({head_sha:head(),id:i+2,name,app:{slug:'github-actions'},status:'completed',conclusion}))]
      return Response.json({total_count:check_runs.length,check_runs})
    }
    if(resource.endsWith('/status'))return Response.json({total_count:0,statuses:[],state:'pending',sha:head()})
    if(resource==='/check-runs/1')return Response.json(analysis())
    assert.fail(resource)
  }
  async function run(job,signal){
    if(!job)return {ready:ctx.ready,project:repo}
    ctx.runs.push(job.issue);(ctx.prompts??=[]).push(job.text)
    const pack=await sourcePack(repo,job.base,'fixture-read',signal,transport)
    const fake=async(file,args,opts)=>{
      if(file==='codex'){
        assert.ok(!JSON.stringify(opts.env).includes('fixture-write'))
        const before=fs.readFileSync(opts.cwd+'/src/index.js','utf8');(ctx.before??=[]).push(before)
        if(ctx.secret)fs.appendFileSync(opts.cwd+'/src/index.js',ctx.secret+'\n')
        fs.appendFileSync(opts.cwd+'/src/index.js',`// attempt ${ctx.runs.length}\n`);return
      }
      if(file==='npm'&&ctx.fail){
        const line=ctx.fail
        return command(process.execPath,['-e',`console.error('AssertionError synthetic-noise src/index.js:${line}:1');process.exit(1)`],opts)
      }
      if(file==='npm')return command(process.execPath,['--check','src/index.js'],opts)
      return command(file,args,opts)
    }
    return execute(job,{allowed:repo,root:scratch,signal,apiKey:'model-fixture',pack,run:fake})
  }
  const options={root,allowed:repo,repoId,requiredChecks:['Test'],token:'fixture-read',writer:{token:'fixture-write',repo,id:repoId},request,run,
    sample:()=>({at:ctx.now,cpus:4,load:0,disk:8000,ram:5000}),now:()=>ctx.now,bridge:async()=>({}),
    deliver:(input,options)=>publish(input,{...options,transport})}
  ctx.options=options;ctx.create=()=>operations(options)
  ctx.step=async app=>{ctx.now+=120001;await app.tick();return app.action({op:'status'})}
  return ctx
}

test('explicit start, three distinct tested corrections through real Git, final checks and no merge',async t=>{
  const ctx=setup(t);ctx.options.requiredChecks=['Test','Build','Lint'];ctx.checks={Test:'failure',Build:'failure',Lint:'failure'}
  const app=ctx.create();await app.tick();assert.equal(ctx.reads,0)
  await assert.rejects(app.action({...start,confirm:false}));await assert.rejects(app.action({...start,repo:'wrong/project'}))
  await app.action(start);await assert.rejects(app.action(start));let s=await ctx.step(app)
  assert.equal(s.jobs[0].state,'tested');assert.equal(ctx.posts,0)
  s=await ctx.step(app);assert.equal(ctx.posts,1);assert.equal(s.cycle.items[0].stage,'review')
  for(const [index,key] of ['Build','Lint','Test'].entries()){
    const n=index+1
    s=await ctx.step(app);assert.equal(s.jobs[n].state,'tested');assert.equal(s.jobs[n].attempt,n)
    s=await ctx.step(app);assert.equal(s.cycle.items[0].stage,'review');ctx.checks[key]='success'
  }
  s=await ctx.step(app);assert.equal(s.cycle.items[0].stage,'manual');assert.equal(ctx.posts,1)
  assert.deepEqual(ctx.runs,[1,1,1,1]);assert.equal(ctx.remote('rev-parse','main'),ctx.base)
  assert.equal(ctx.remote('rev-list','--count','main..'+ctx.pr),'4')
  assert.ok(!JSON.stringify(s).includes('fixture-write'))
})
test('later arrivals, skipped issues, deduplication, no writer, pause, explicit restart and stop',async t=>{
  const ctx=setup(t);ctx.options.writer=null
  const app=ctx.create();await app.action(start);await ctx.step(app)
  ctx.issues.push(item(2,{locked:true}),item(3));let s=await ctx.step(app)
  assert.equal(s.cycle.items[0].stage,'patch');assert.equal(ctx.posts,0);assert.deepEqual(ctx.runs,[1,3])
  ctx.issues[1].locked=false;await app.action({...start,op:'pause'});await ctx.step(app);assert.deepEqual(ctx.runs,[1,3])
  const reopened=ctx.create();await ctx.step(reopened);assert.equal(ctx.runs.length,2)
  await reopened.action({...start,op:'resume'});s=await ctx.step(reopened);assert.deepEqual(ctx.runs,[1,3,2])
  await reopened.action({...start,op:'stop'});ctx.issues.push(item(4));s=await ctx.step(reopened);assert.equal(s.cycle.status,'stopped');assert.equal(ctx.runs.length,3)
})
test('fresh approval at dispatch, bounded queue and fail closed on repository changes',async t=>{
  const ctx=setup(t),app=ctx.create();ctx.ready=false
  ctx.issues=Array.from({length:14},(_,n)=>item(n+1));ctx.issues[13].labels=[{name:'P0'}]
  await app.action(start);let s=await ctx.step(app);assert.equal(s.jobs.length,10);assert.equal(s.jobs[0].issue,14)
  ctx.issues[13].locked=true;ctx.ready=true;await app.tick();assert.equal(ctx.runs.length,0)
  ctx.replaced=true;s=await ctx.step(app);assert.equal(s.cycle.status,'paused');assert.equal(ctx.runs.length,0)
  await assert.rejects(app.action({...start,op:'resume'}))
  await app.action({...start,op:'stop'});s=await ctx.step(app);assert.ok(s.jobs.every(j=>['cancelled','revoked'].includes(j.state)))
})
test('ambiguous PR response pauses before retry and leaves patch available',async t=>{
  const ctx=setup(t),app=ctx.create();ctx.lost=true;await app.action(start);await ctx.step(app);const s=await ctx.step(app)
  assert.equal(s.cycle.status,'paused');assert.equal(s.cycle.items[0].stage,'uncertain');assert.equal(ctx.posts,1)
  await ctx.step(app);assert.equal(ctx.posts,1)
  assert.ok((await app.action({op:'result',repo,id:s.jobs[0].id})).patch)
})
test('clean review waits for manual decision, no correction, no automatic approval',async t=>{
  const ctx=setup(t),app=ctx.create();ctx.conclusion='success';await app.action(start);await ctx.step(app);await ctx.step(app)
  const s=await ctx.step(app);assert.equal(s.cycle.items[0].stage,'manual');assert.equal(ctx.runs.length,1);assert.equal(ctx.posts,1)
})

test('a reused or wrongly scoped writer is ignored, explicit publication opt-in required',async t=>{
  for(const mode of ['reused','mismatch','disabled']){
    const ctx=setup(t)
    if(mode==='reused')ctx.options.writer.token=ctx.options.token
    if(mode==='mismatch')ctx.options.writer.id=999
    const app=ctx.create();const view=await app.action({...start,publish:mode!=='disabled'})
    assert.equal(view.publish,false)
    await ctx.step(app);const state=await ctx.step(app)
    assert.equal(ctx.posts,0);assert.equal(state.cycle.items[0].stage,'patch')
  }
})
test('stop cancels a live dispatch and does not trigger a second execution',async t=>{
  const ctx=setup(t)
  let release,aborted=false
  const ready=new Promise(r=>release=r)
  ctx.options.run=async(job,signal)=>{
    if(!job)return {ready:true,project:repo}
    release()
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(Error())}))
  }
  const app=ctx.create();await app.action(start);const task=app.tick();await ready
  await app.action({...start,op:'stop'});await task
  const state=await ctx.step(app);assert.equal(aborted,true);assert.equal(ctx.posts,0)
  assert.equal(state.jobs[0].state,'cancelled');assert.equal(state.cycle.status,'stopped')
})

const located=(sha,line=1)=>full(sha,{score:4,count:1,locations:`Fixture narrative \`src/index.js:${line}\`.`})
test('pass only category, source path and line from Graphify into an isolated tested correction',async t=>{
  const ctx=setup(t),app=ctx.create();ctx.report=located;ctx.conclusion='success'
  await app.action(start);await ctx.step(app);await ctx.step(app)
  const s=await ctx.step(app)
  assert.equal(s.jobs[1].state,'tested');assert.equal(ctx.prompts.length,2)
  assert.match(ctx.prompts[1],/Graphify P2 in src\/index\.js:1/)
  assert.doesNotMatch(ctx.prompts[1],/narrative|fixture|agent_instructions|impact|Merge confidence/i)
  await ctx.step(app);assert.equal(ctx.remote('rev-list','--count','main..'+ctx.pr),'2')
})
test('waiting full review and contradictory P2 block even if CI fails',async t=>{
  const ctx=setup(t),app=ctx.create();await app.action(start);await ctx.step(app);await ctx.step(app)
  for(const output of [sha=>({...full(sha),title:'Fix check passed: 1 finding fixed · full review queued'}),
    sha=>full(sha,{score:3,count:2,detailCount:0,locations:'Fixture `src/index.js:1`'})]){
    ctx.report=output;const s=await ctx.step(app)
    assert.equal(s.cycle.items[0].stage,output(ctx.base).title.startsWith('Fix')?'review':'hold');assert.equal(s.jobs.length,1);assert.equal(ctx.runs.length,1)
  }
})
test('changed location revokes a waiting correction or prevents a stale push at the same PR head',async t=>{
  for(const ready of [false,true]){
    const ctx=setup(t),app=ctx.create();ctx.report=located;ctx.conclusion='success'
    await app.action(start);await ctx.step(app);await ctx.step(app)
    ctx.ready=ready;let s=await ctx.step(app);assert.equal(s.jobs[1].state,ready?'tested':'waiting')
    ctx.ready=true;ctx.report=sha=>located(sha,2);s=await ctx.step(app)
    if(ready)assert.equal(s.cycle.items[0].stage,'uncertain')
    else assert.equal(s.jobs[1].state,'revoked')
    assert.equal(ctx.remote('rev-list','--count','main..'+ctx.pr),'1')
  }
})

test('red local tests survive restart privately, reapply the exact patch and publish only after green',async t=>{
  const ctx=setup(t);ctx.fail=2;ctx.issues[0].body='fixture-issue-prose';let app=ctx.create();await app.action(start)
  const s=await ctx.step(app);assert.equal(s.jobs[0].state,'red');assert.equal(ctx.posts,0)
  await assert.rejects(app.action({repo,op:'result',id:s.jobs[0].id}))
  app=ctx.create();assert.equal((await ctx.step(app)).cycle.status,'paused');assert.equal(ctx.runs.length,1)
  ctx.fail=false;await app.action({...start,op:'resume'});const fixed=await ctx.step(app)
  assert.equal(fixed.jobs[1].state,'tested');assert.equal(ctx.posts,0);assert.match(ctx.before[1],/attempt 1/)
  assert.match(ctx.prompts[1],/Assertion in src\/index.js:2/);assert.doesNotMatch(ctx.prompts[1],/synthetic-noise|fixture-issue-prose/)
  await ctx.step(app);assert.equal(ctx.posts,1);assert.match(ctx.remote('show',ctx.pr+':src/index.js'),/attempt 1\n\/\/ attempt 2/)
})
test('unchanged local or CI failure pauses the issue until a fresh operator decision',async t=>{
  for(const local of [true,false]){
    const ctx=setup(t),app=ctx.create();ctx.fail=local?1:0;await app.action(start)
    for(let n=0;n<(local?3:5);n++)await ctx.step(app)
    let s=await ctx.step(app);assert.equal(s.cycle.items[0].stage,'hold');assert.match(s.cycle.items[0].reason,/Fortschritt/)
    assert.equal(ctx.runs.length,2);assert.equal(ctx.posts,local?0:1)
    await assert.rejects(app.action({...start,op:'retry',issue:1,confirm:false}))
    ctx.fail=0;await app.action({...start,op:'retry',issue:1});s=await ctx.step(app);assert.equal(s.jobs[2].state,'tested')
  }
})
test('triage unlocks only after proven completion and never changes labels or writes to GitHub',async t=>{
  const ctx=setup(t);ctx.options.writer=null;const app=ctx.create()
  ctx.issues=[item(1,{body:'Depends on #20'}),item(2,{body:'Depends on #20',labels:[{name:'blocked'}]}),item(3,{body:'Depends on #4'}),item(4,{body:'Depends on #3'})]
  await app.action(start);let s=await ctx.step(app);assert.equal(s.cycle.triage[0].dependencies[0].state,'missing')
  assert.equal(s.cycle.triage[2].dependencies[0].state,'cycle')
  ctx.predecessor=item(20,{state:'closed',state_reason:'not_planned'});s=await ctx.step(app);assert.equal(s.cycle.triage[0].dependencies[0].state,'failed');assert.deepEqual(ctx.runs,[])
  ctx.predecessor.state_reason='completed';s=await ctx.step(app);assert.deepEqual(ctx.runs,[1]);assert.equal(s.cycle.triage[1].manualUnlock,true)
  await ctx.step(app);assert.equal(ctx.posts,0);assert.deepEqual(ctx.runs,[1]);assert.equal(ctx.issues[1].labels[0].name,'blocked')
})
test('protect foreign and corrupted journals byte for byte and recover with a valid copy',async t=>{
  const ctx=setup(t),file=ctx.options.root+'/project-run.json',app=ctx.create();await app.action(start);await ctx.step(app)
  const saved=fs.readFileSync(file,'utf8')
  for(const bad of ['{','{}','null',JSON.stringify({...JSON.parse(saved),items:{1:null}}),JSON.stringify({...JSON.parse(saved),repo:'another/project'})]){
    fs.writeFileSync(file,bad);const locked=ctx.create();const s=await ctx.step(locked);assert.equal(s.cycle.status,'locked')
    for(const op of ['start','stop','resume','pause'])await assert.rejects(locked.action({...start,op}))
    assert.equal(fs.readFileSync(file,'utf8'),bad)
  }
  fs.writeFileSync(file,saved);const recovered=ctx.create();assert.equal((await ctx.step(recovered)).cycle.status,'paused');assert.equal(ctx.posts,0)
})
test('time budget, missing checks and changed project base never release an unchecked patch',async t=>{
  const ctx=setup(t),app=ctx.create();await app.action(start);await ctx.step(app);await ctx.step(app)
  ctx.checks={};let s=await ctx.step(app);assert.equal(s.cycle.items[0].stage,'review');assert.match(s.cycle.items[0].reason,/fehlt/)
  ctx.now+=1800001;s=await ctx.step(app);assert.equal(s.cycle.items[0].stage,'hold');assert.equal(ctx.runs.length,1)
  ctx.now+=14400000;s=await ctx.step(app);assert.equal(s.cycle.status,'paused');assert.match(s.cycle.notice,/Zeitbudget/)
  await app.action({...start,op:'resume'});await app.action({...start,op:'retry',issue:1});ctx.tip='f'.repeat(40)
  s=await ctx.step(app);assert.equal(s.cycle.items[0].stage,'attention');assert.equal(ctx.runs.length,1)
})
test('missing required configuration disables publishing and synthetic secrets never escape into a patch',async t=>{
  for(const mode of ['config','model','writer','prompt']){
    const ctx=setup(t);if(mode==='config')ctx.options.requiredChecks=[]
    if(mode==='model')ctx.secret='model-fixture'
    if(mode==='writer')ctx.secret='fixture-write'
    if(mode==='prompt')ctx.issues[0].body='fixture-read'
    const app=ctx.create();await app.action(start);await ctx.step(app);const s=await ctx.step(app)
    if(mode==='config')assert.equal(s.cycle.items[0].stage,'patch')
    else assert.ok(!s.jobs.some(j=>j.state==='tested'))
    assert.equal(ctx.posts,0);assert.doesNotMatch(JSON.stringify(s),/fixture-(write|read)|model-fixture/)
  }
})

test('explicit budget per issue persists across pause and requires a separate decision after eight runs',async t=>{
  const ctx=setup(t);ctx.options.writer=null
  ctx.options.run=async job=>job?{tested:false,base:job.base,patch:'version '+(++ctx.counter),diagnostic:{category:'tests',failed:12-ctx.counter}}:{ready:true,project:repo}
  ctx.counter=0;const app=ctx.create();await app.action(start)
  for(let n=0;n<10;n++)await ctx.step(app)
  const s=await app.action({op:'status'});assert.equal(ctx.counter,8);assert.equal(s.cycle.items[0].stage,'hold');assert.match(s.cycle.items[0].reason,/Aufrufbudget/)
  await app.action({...start,op:'pause'});await app.action({...start,op:'resume'});await ctx.step(app);assert.equal(ctx.counter,8)
  await app.action({...start,op:'retry',issue:1});await ctx.step(app);assert.equal(ctx.counter,9)
})
test('project budget stops new dispatches, confirms again and never bypasses project checks',async t=>{
  const ctx=setup(t);ctx.options.writer=null;ctx.issues=Array.from({length:26},(_,n)=>item(n+1))
  ctx.options.run=async job=>{if(!job)return {ready:true,project:repo};ctx.runs.push(job.issue);return {tested:true,base:job.base,patch:'fixture'}}
  const app=ctx.create();await app.action(start)
  for(let i=0;i<26;i++)await ctx.step(app)
  const s=await app.action({op:'status'});assert.equal(s.cycle.status,'paused');assert.equal(ctx.runs.length,24)
  ctx.issues[24].locked=true;await app.action({...start,op:'resume'});await ctx.step(app);await ctx.step(app)
  assert.equal(ctx.runs.includes(25),false);assert.equal(ctx.runs.at(-1),26)
})
test('expired review cannot retain a green result between scans or after restart',async t=>{
  const ctx=setup(t),app=ctx.create();ctx.conclusion='success';await app.action(start);await ctx.step(app);await ctx.step(app)
  assert.equal((await ctx.step(app)).cycle.items[0].stage,'manual');ctx.now+=150001
  const stale=await app.action({op:'status'});assert.equal(stale.cycle.items[0].stage,'review');assert.match(stale.cycle.items[0].reason,/veraltet/)
  const restarted=ctx.create();assert.equal((await restarted.action({op:'status'})).cycle.items[0].stage,'review')
})
test('an unreadable queue leaves the project journal intact and blocks automatic actions',async t=>{
  const ctx=setup(t),app=ctx.create();await app.action(start);const file=ctx.options.root+'/project-run.json',before=fs.readFileSync(file)
  fs.writeFileSync(ctx.options.root+'/operations.json','[');const blocked=ctx.create();assert.equal((await ctx.step(blocked)).cycle.status,'locked')
  await assert.rejects(blocked.action(start));assert.deepEqual(fs.readFileSync(file),before);assert.equal(ctx.runs.length,0)
})

test('even a stopped foreign journal cannot be replaced by a new start',async t=>{
  const ctx=setup(t),file=ctx.options.root+'/project-run.json',original=ctx.create()
  await original.action(start);await original.action({...start,op:'stop'})
  const saved=fs.readFileSync(file,'utf8');assert.equal(JSON.parse(saved).status,'stopped')
  const reads=ctx.reads
  for(const scope of [{allowed:'team/other',repoId:53},{allowed:repo,repoId:53}]){
    const changed=operations({...ctx.options,...scope})
    const s=await ctx.step(changed);assert.equal(s.cycle.status,'locked');assert.match(s.cycle.notice,/Fremdes/)
    await assert.rejects(changed.action({...start,repo:scope.allowed}),/Gespeicherten Lauf/)
    assert.equal(fs.readFileSync(file,'utf8'),saved);assert.equal(ctx.reads,reads)
  }
})

test('rejected issue text does not consume a queue slot or displace an eligible issue',async t=>{
  const ctx=setup(t);ctx.ready=false
  ctx.issues=[item(1,{body:'x'.repeat(24001)}),item(2,{body:'fixture-read'}),...Array.from({length:10},(_,i)=>item(i+3))]
  const app=ctx.create();await app.action(start);const s=await ctx.step(app)
  assert.deepEqual(s.jobs.map(j=>j.issue),[3,4,5,6,7,8,9,10,11,12])
  assert.ok(s.cycle.items.slice(0,2).every(i=>i.stage==='attention'));assert.equal(s.cycle.used,0)
})
