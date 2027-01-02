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
    if(resource==='')return Response.json(ctx.replaced?{...project,id:53}:project)
    if(resource==='/issues'){
      if(ctx.blocked)throw Error('pause')
      return Response.json([...ctx.issues,...(ctx.pr?[item(300,{pull_request:{}})]:[])])
    }
    if(resource==='/pulls')return Response.json(ctx.pr?[pull()]:[])
    if(resource==='/commits')return Response.json([{sha:base}])
    if(resource==='/git/ref/heads/main')return Response.json({ref:'refs/heads/main',object:{sha:base,type:'commit'}})
    if(resource==='/pulls/300')return Response.json(pull())
    if(resource.endsWith('/check-runs'))return Response.json({total_count:2,check_runs:[analysis(),{...analysis(),id:2,name:'Test',app:{slug:'github-actions'},conclusion:ctx.conclusion}]})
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
        fs.appendFileSync(opts.cwd+'/src/index.js',`// attempt ${ctx.runs.length}\n`);return
      }
      if(file==='npm')return command(process.execPath,['--check','src/index.js'],opts)
      return command(file,args,opts)
    }
    return execute(job,{allowed:repo,root:scratch,signal,apiKey:'model-fixture',pack,run:fake})
  }
  const options={root,allowed:repo,repoId,token:'fixture-read',writer:{token:'fixture-write',repo,id:repoId},request,run,
    sample:()=>({at:ctx.now,cpus:4,load:0,disk:8000,ram:5000}),now:()=>ctx.now,bridge:async()=>({}),
    deliver:(input,options)=>publish(input,{...options,transport})}
  ctx.options=options;ctx.create=()=>operations(options)
  ctx.step=async app=>{ctx.now+=120001;await app.tick();return app.action({op:'status'})}
  return ctx
}

test('explicit start through real Git snapshot, model stand-in, fake PR, two tested corrections and no merge',async t=>{
  const ctx=setup(t),app=ctx.create();await app.tick();assert.equal(ctx.reads,0)
  await assert.rejects(app.action({...start,confirm:false}));await assert.rejects(app.action({...start,repo:'wrong/project'}))
  await app.action(start);await assert.rejects(app.action(start));let s=await ctx.step(app)
  assert.equal(s.jobs[0].state,'tested');assert.equal(ctx.posts,0)
  s=await ctx.step(app);assert.equal(ctx.posts,1);assert.equal(s.cycle.items[0].stage,'review')
  for(let n=1;n<=2;n++){
    s=await ctx.step(app);assert.equal(s.jobs[n].state,'tested');assert.equal(s.jobs[n].attempt,n)
    s=await ctx.step(app);assert.equal(s.cycle.items[0].stage,'review')
  }
  s=await ctx.step(app);assert.equal(s.cycle.items[0].stage,'limit');assert.equal(ctx.posts,1)
  assert.deepEqual(ctx.runs,[1,1,1]);assert.equal(ctx.remote('rev-parse','main'),ctx.base)
  assert.equal(ctx.remote('rev-list','--count','main..'+ctx.pr),'3')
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
  assert.match(ctx.prompts[1],/Graphify P2 in src\/index\.js:1 prüfen/)
  assert.doesNotMatch(ctx.prompts[1],/narrative|fixture|agent_instructions|impact|Merge confidence/i)
  await ctx.step(app);assert.equal(ctx.remote('rev-list','--count','main..'+ctx.pr),'2')
})
test('waiting full review and contradictory P2 block even if CI fails',async t=>{
  const ctx=setup(t),app=ctx.create();await app.action(start);await ctx.step(app);await ctx.step(app)
  for(const output of [sha=>({...full(sha),title:'Fix check passed: 1 finding fixed · full review queued'}),
    sha=>full(sha,{score:3,count:2,detailCount:0,locations:'Fixture `src/index.js:1`'})]){
    ctx.report=output;const s=await ctx.step(app)
    assert.equal(s.cycle.items[0].stage,'review');assert.equal(s.jobs.length,1);assert.equal(ctx.runs.length,1)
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
