import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {publish} from '../dashboard/publish.mjs'

const signed=patch=>({patch,digest:createHash('sha256').update(patch).digest('hex')})
const repo='example/project',repoId=123,issue=17,defaultBranch='main',writeToken='fixture-only'
const project={id:repoId,full_name:repo,default_branch:defaultBranch}
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'publish-test-')),transport=join(root,'origin.git')
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const env={PATH:'/usr/bin:/bin',HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
    GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.org',GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'test@example.org'}
  const git=(args,input)=>execFileSync('git',args,{cwd:root,input,encoding:'utf8',env})
  const remote=(...args)=>git(['--git-dir='+transport,...args]).trim()
  const branch=`happy/issues/${issue}-${randomUUID()}`,ref='refs/heads/'+branch
  git(['init','-q','--bare','-b','main',transport])
  git(['init','-q','-b','main'])
  function stage(path,value,mode='100644'){
    const id=mode==='160000'?value:git(['hash-object','-w','--stdin'],value).trim()
    git(['update-index','--add','--cacheinfo',mode,id,path])
  }
  stage('src/index.js','old\n')
  git(['commit','-qm','base'])
  git(['push','-q',transport,'main'])
  const base=remote('rev-parse','main')
  function change(path='src/index.js',value='new\n',mode='100644',parent=base){
    if(parent!==base)git(['fetch','-q',transport,parent])
    git(['read-tree',parent])
    stage(path,value,mode)
    return signed(git(['diff','--cached','--binary','--no-ext-diff',parent]))
  }
  const job={repo,repoId,issue,base,defaultBranch,branch,...change()}
  const events=[]
  const current=()=>remote('for-each-ref','--format=%(objectname)',ref)
  const mock={project,edit:p=>p}
  async function request(url,options){
    const {method,headers,redirect,body,signal}=options
    assert.equal(headers.Authorization,`Bearer ${writeToken}`)
    assert.equal(redirect,'error');assert.equal(signal.aborted,false)
    const prefix=`https://api.github.com/repos/${repo}`
    assert.ok(url.startsWith(prefix)&&!url.includes(writeToken))
    const path=url.slice(prefix.length)
    events.push(`${method} ${path}`)
    if(path===''&&method==='GET')return Response.json(mock.project)
    if(path==='/git/ref/heads/main'&&method==='GET')return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:remote('rev-parse','main')}})
    if(path==='/pulls'&&method==='POST'){
      assert.deepEqual(JSON.parse(body),{title:'Issue #17',body:'Closes #17',head:branch,base:'main'})
      assert.ok(current())
      if(mock.fail)throw Error(writeToken)
    }else assert.equal(`${method} ${path}`,'GET /pulls/73')
    return Response.json(mock.edit({number:73,state:'open',merged:false,
      head:{repo:project,ref:branch,sha:current()},base:{repo:project,ref:'main'}}),{status:method==='POST'?201:200})
  }
  const opts={allowed:repo,allowedId:String(repoId),guard:async()=>{events.push('guard')},transport,request,writeToken}
  const run=(values={},options={})=>publish({...job,...values},{...opts,...options})
  return {run,job,base,branch,ref,mock,remote,events,current,change}
}

test('create a new branch, open one PR, fast-forward the same branch for corrections',async t=>{
  const {run,base,branch,change,current,events,remote}=setup(t)
  const first=await run({title:'untrusted',body:'untrusted'})
  assert.deepEqual(first,{number:73,head:current(),branch})
  assert.equal(remote('show','-s','--format=%P %s',branch),`${base} Issue #17`)
  assert.equal(remote('show',branch+':src/index.js'),'new')
  assert.equal(events.filter(e=>e==='guard').length,2)
  assert.deepEqual(events.slice(-2),['guard','POST /pulls'])
  const second=await run({pr:73,base:first.head,...change('src/index.js','fixed\n','100644',first.head)})
  assert.equal(second.number,73);assert.equal(second.head,current())
  assert.equal(remote('rev-parse',branch+'^'),first.head)
  assert.equal(remote('show',branch+':src/index.js'),'fixed')
  assert.equal(remote('rev-parse','main'),base)
  assert.equal(events.filter(e=>e==='guard').length,3)
  assert.equal(events.filter(e=>e.startsWith('POST')).length,1)
  assert.ok(!remote('config','--list').includes(writeToken))
})

test('reject untrusted inputs, stale base, repository replacement and cancellation',async t=>{
  const {run,base,current,job,events,mock}=setup(t)
  for(const values of [{repo:'example/other'},{repoId:999},{issue:0},{issue:18},{branch:'main'},
    {branch:job.branch+'\n'},{branch:'happy/issues/17-00000000-0000-5000-8000-000000000000'},
    {pr:0},{pr:'73'},{digest:'wrong'},{...signed('x'.repeat(262145))},{...signed('x\0')},{base:'0'.repeat(40)}]){
    await assert.rejects(run(values),/Veröffentlichung prüfen/)
  }
  await assert.rejects(run({},{signal:AbortSignal.abort()}))
  await assert.rejects(run({},{transport:'https://example.invalid'}))
  for(const change of [{id:222},{full_name:'other/project'},{default_branch:'new'}]){
    mock.project={...project,...change}
    await assert.rejects(run())
  }
  assert.ok(base);assert.equal(current(),'');assert.ok(!events.includes('guard'))
})

test('reject control paths, ambiguous headers, modes, gitlinks and binary content before push',async t=>{
  const {run,job,change,current,events}=setup(t)
  for(const path of ['.github/workflows/run.yml','src/.hidden/x.js','app/ci/setup.js','src/AGENTS.md',
    'tests/agents.js','lib/package.json','src/manifest.js','lib/build.rs','src/vite.config.ts',
    'src/config.js','src/with space.js','src/ä.js','src/a\\b.js','root.js']){
    await assert.rejects(run(change(path)),/Veröffentlichung prüfen/,path)
  }
  for(const values of [change('src/tool.js','x','100755'),change('src/link.js','target','120000'),
    change('src/sub.js',job.base,'160000'),change('src/file.js','x\0y'),
    signed(job.patch.replaceAll('src/index.js','../index.js')),signed('unreviewed\n'+job.patch)]){
    await assert.rejects(run(values))
  }
  assert.equal(current(),'');assert.ok(!events.includes('guard'))
})

test('a colliding ref cannot be reused, even when the push would fast-forward',async t=>{
  const {run,ref,remote,base,current,events}=setup(t)
  remote('update-ref',ref,base)
  await assert.rejects(run())
  assert.equal(current(),base);assert.ok(!events.includes('POST /pulls'))
})

test('a correction refuses a fork, changed target, closed PR or concurrent head change',async t=>{
  const {run,ref,mock,remote,change,base,current,events}=setup(t)
  const first=await run(),fix={pr:73,base:first.head,...change('src/fix.ts','fixed\n','100644',first.head)}
  for(const edit of [p=>p.state='closed',p=>p.number=74,p=>p.head.repo.id=222,p=>p.head.ref='other',
    p=>p.base.ref='other',p=>p.base.repo.full_name='other/repo',p=>p.head.sha=base]){
    mock.edit=p=>{const copy=JSON.parse(JSON.stringify(p));edit(copy);return copy}
    await assert.rejects(run(fix));assert.equal(current(),first.head)
  }
  mock.edit=p=>p
  await assert.rejects(run(fix,{guard:async()=>{remote('update-ref',ref,base,first.head)}}))
  assert.equal(current(),base);assert.equal(events.filter(e=>e.startsWith('POST')).length,1)
})

test('guard stops each mutation independently and an ambiguous POST is never retried',async t=>{
  const {run,current,events}=setup(t)
  const controller=new AbortController()
  await assert.rejects(run({},{signal:controller.signal,guard:async()=>controller.abort()}))
  assert.equal(current(),'')
  let count=0
  await assert.rejects(run({},{guard:async()=>{if(++count===2)throw Error('paused')}}))
  assert.ok(current());assert.equal(count,2);assert.ok(!events.includes('POST /pulls'))
  const other=setup(t);other.mock.fail=true
  await assert.rejects(other.run(),e=>e.message==='Veröffentlichung prüfen')
  assert.ok(other.current());assert.equal(other.events.filter(e=>e==='POST /pulls').length,1)
})

test('reject credential-shaped patch bytes before any request and verify canonical GitHub casing by ID',async t=>{
  const {run,change,mock,events,current}=setup(t)
  for(const value of ['fixture-only','sk-proj-'+'f'.repeat(32),'github_pat_'+'g'.repeat(24)])await assert.rejects(run(change('src/index.js',value+'\n')))
  assert.deepEqual(events,[]);assert.equal(current(),'')
  mock.project={...mock.project,full_name:repo.toUpperCase()}
  assert.equal((await run()).number,73)
})
