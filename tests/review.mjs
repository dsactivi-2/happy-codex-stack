import {app,full} from './graphify-fixture.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {review} from '../dashboard/review.mjs'

const repo='team/project', number=27, token='mock-access-only', head='a'.repeat(40)
const input={repo,number}, base='/repos/'+repo, commit=base+'/commits/'+head
const run={id:1,name:'Graphify',app,head_sha:head,status:'completed',conclusion:'success'}
const zero=full(head)
const status={id:1,context:'build',state:'success'}
const note={message:'Check this location',annotation_level:'notice'}
const many=sample=>Array.from({length:101},(_,i)=>({...sample,id:i+1}))

// No test uses the ambient fetch. Reject unexpected hosts, endpoints and writes.
async function simulate(overrides={}){
  const cfg={runs:[run],statuses:[status],output:zero,notes:[],opinions:[],threads:[],...overrides}
  const calls=[]
  let snapshots=0,scans=0
  async function request(url,options){
    const {origin,pathname,searchParams}=new URL(url)
    calls.push(pathname)
    assert.equal(origin,'https://api.github.com')
    assert.equal(options.redirect,'error')
    assert.equal(options.headers.authorization,'Bearer '+token)
    assert.ok(options.signal instanceof AbortSignal)
    assert.ok(!url.includes(token))
    const reply=data=>Response.json(data)
    if(cfg.error)throw Error(token)
    if(cfg.http)return new Response(token,{status:cfg.http})
    if(pathname==='/graphql'){
      assert.equal(options.method,'POST')
      const {query,variables:v}=JSON.parse(options.body)
      assert.match(query,/^query Review/)
      assert.doesNotMatch(query,/mutation/)
      assert.deepEqual([v.owner,v.name,v.number],['team','project',number])
      if(cfg.partial)return reply({errors:[{message:token}],data:{}})
      if(!v.threads && !v.reviews)snapshots++
      const connection=(items,cursor)=>{
        const offset=Number(cursor), end=offset+100
        return {totalCount:items.length,nodes:items.slice(offset,end),
          pageInfo:{hasNextPage:end<items.length,endCursor:String(end)}}
      }
      const pr={state:'OPEN',isDraft:false,reviewDecision:null,reviewRequests:{totalCount:0},pending:{totalCount:0},
        headRefOid:cfg.changed && snapshots>1?'b'.repeat(40):head,
        reviewThreads:v.getThreads?connection(cfg.threads,v.threads):undefined,
        latestOpinionatedReviews:v.getReviews?connection(cfg.opinions,v.reviews):undefined,...cfg.pr}
      return reply({data:{repository:{nameWithOwner:cfg.repository??repo,pullRequest:pr}}})
    }
    assert.equal(options.method,'GET')
    assert.equal(options.body,undefined)
    const page=items=>{
      assert.equal(searchParams.get('per_page'),'100')
      const offset=(Number(searchParams.get('page'))-1)*100
      return items.slice(offset,offset+100)
    }
    if(pathname===commit+'/check-runs'){
      assert.equal(searchParams.get('filter'),'latest')
      if(searchParams.get('page')==='1')scans++
      const runs=scans>1&&cfg.latest?cfg.latest:cfg.runs
      return reply({check_runs:page(runs),total_count:runs.length})
    }
    if(pathname===commit+'/status'&&scans>1&&cfg.late)return reply({statuses:cfg.late,total_count:cfg.late.length,sha:head,state:'success'})
    if(pathname===commit+'/status')return reply({statuses:page(cfg.statuses),sha:head,
      total_count:cfg.statuses.length,state:cfg.combined??(cfg.statuses.length?'success':'pending')})
    if(pathname===base+'/check-runs/1')return reply({...run,details_url:'https://example.invalid/',
      output:{...cfg.output,annotations_url:'https://example.invalid/'},...cfg.detail})
    if(pathname===base+'/check-runs/1/annotations')return reply(page(cfg.notes))
    assert.fail('Unexpected endpoint')
  }
  const options={allowed:repo,token,request}
  if('requiredChecks' in cfg)options.requiredChecks=cfg.requiredChecks
  const result=await review(input,options)
  assert.ok(!JSON.stringify(result).includes(token))
  assert.equal(result.blocked,result.reasons.length>0)
  assert.equal(typeof result.waiting,'boolean')
  assert.equal(typeof result.pending,'boolean')
  if(!result.correctable){
    assert.deepEqual(result.failures,[])
    assert.deepEqual(result.diagnostics,[])
    assert.deepEqual(result.hints,[])
  }
  return {...result,calls}
}

test('pin the PR head, read both kinds of checks and fetch full Graphify details',async()=>{
  const r=await simulate()
  assert.equal(r.blocked,false)
  assert.equal(r.head,head)
  assert.deepEqual(r.checks,[{name:'Graphify',status:'success'},{name:'build',status:'success'}])
  assert.deepEqual(r.graphify,['Keine Befunde gemeldet'])
  assert.deepEqual(r.calls,['/graphql',commit+'/check-runs',commit+'/status',base+'/check-runs/1',commit+'/check-runs',commit+'/status','/graphql'])
  assert.equal((await simulate({statuses:[]})).blocked,false)
})

test('reject unrelated or malformed input before any request',async()=>{
  let calls=0
  for(const [arg,allowed,key] of [[input,'Team/project',token],[input,repo,''],[{repo,number:0},repo,token],
    [{repo:'team/..',number},'team/..',token],[{repo:'team/p?q',number},'team/p?q',token]]){
    const r=await review(arg,{allowed,token:key,request:()=>{calls++}})
    assert.equal(r.blocked,true)
  }
  assert.equal(calls,0)
})

test('success cannot hide severe, unclear, truncated or missing details',async()=>{
  for(const field of ['title','summary','text']){
    const r=await simulate({output:{...zero,[field]:'x'.repeat(50000)+'\nCRITICAL: '+token}})
    assert.equal(r.blocked,true)
    assert.equal(r.correctable,false)
  }
  for(const text of ['High','blockierend','0 findings\n[truncated]','New format','…',token]){
    const r=await simulate({output:{...zero,text}})
    assert.equal(r.blocked,true)
  }
  for(const cfg of [{runs:[]},{output:{...zero,summary:null}},{output:{...zero,annotations_count:1}},
    {output:{...zero,text:undefined}},{output:{...zero,truncated:true}},{detail:{head_sha:'b'.repeat(40)}},{detail:{conclusion:'failure'}}]){
    assert.equal((await simulate(cfg)).blocked,true)
  }
})

test('read all annotation pages and inspect raw details without disclosing them',async()=>{
  const notes=many(note)
  notes.at(-1).raw_details='HIGH '+token
  const r=await simulate({output:{...zero,annotations_count:101},notes})
  assert.equal(r.blocked,true)
  assert.equal(r.correctable,false)
  assert.equal(r.calls.filter(path=>path.endsWith('/annotations')).length,2)
})

test('read paged checks, statuses, latest opinions and unresolved threads independently',async()=>{
  const runs=many({...run,name:'build',app:{slug:'github-actions'}})
  runs[0]=run
  runs.at(-1).conclusion='failure'
  const statuses=many(status).map(s=>({...s,context:'context-'+s.id}))
  statuses.at(-1).state='pending'
  const threads=many({isResolved:true}).map(t=>({...t,id:String(t.id)}))
  threads.at(-1).isResolved=false
  const opinions=many({state:'APPROVED'}).map(o=>({...o,id:String(o.id)}))
  opinions.at(-1).state='CHANGES_REQUESTED'
  const r=await simulate({runs,statuses,threads,opinions,combined:'pending'})
  assert.equal(r.checks.length,202)
  assert.equal(r.threads,1)
  assert.equal(r.reviews,1)
  assert.equal(r.blocked,true)
  assert.equal(r.reasons.length,4)
  assert.equal((await simulate({threads})).threads,1)
  assert.equal((await simulate({opinions})).reviews,1)
})

test('fail closed for unavailable, inconsistent, incomplete or pending evidence',async()=>{
  for(const cfg of [{error:true},{partial:true},{http:302},{http:403},{http:429},{changed:true},
    {runs:[run,run]},{statuses:[{...status,state:'error'}]},{statuses:[{...status,context:'Graphify'}]},
    {pr:{state:'CLOSED'}},{pr:{isDraft:true}},{pr:{reviewDecision:'REVIEW_REQUIRED'}},
    {pr:{reviewDecision:'CHANGES_REQUESTED'}},{pr:{reviewDecision:undefined}},
    {pr:{reviewRequests:{totalCount:1}}},{pr:{pending:{totalCount:1}}},
    {pr:{reviewThreads:{totalCount:1,nodes:[],pageInfo:{hasNextPage:false}}}},
    {threads:[{id:'x'}]},{runs:[{...run,name:token}]},{runs:[{...run,head_sha:'b'.repeat(40)}]},
    {runs:[{...run,status:'in_progress',conclusion:null}]},{runs:[{...run,conclusion:'skipped'}]}]){
    assert.equal((await simulate(cfg)).blocked,true)
  }
})

test('clean full reports with high impact, instruction-file notice, static disclaimer and metadata are not fixes',async()=>{
  for(const output of [full(head,{review:10,prefix:'**This PR changes instructions that AI tools follow.** It changes `AGENTS.md`. AI code review and coding tools read this file and follow what it says, so this change affects how those tools behave. Please review it carefully.'}),
    full(head,{history:'**Since the last review:** 1 of 1 fixed, 0 open',body:'1 of 1 earlier findings resolved · ',advisory:true})]){
    const r=await simulate({output});assert.equal(r.correctable,false);assert.equal(r.blocked,false)
  }
})

test('a successful fix check, waiting review, impostor, conflicting counts or wrong head cannot release or trigger a job',async()=>{
  const failed={...run,id:5,name:'Tests',app:{slug:'github-actions'},conclusion:'failure'}
  for(const output of [
    {...zero,title:'Fix check passed: 1 finding fixed · full review queued'},
    {...zero,title:'New commits: review starts once pushes stop for 30 minutes'},
    {...zero,summary:'No issues reported'},full('b'.repeat(40)),
    full(head,{score:3,count:2,review:9,detailCount:0,history:'**Since the last review:** 0 of 2 fixed, 2 open',locations:'Fixture `src/unit.js:17`',body:'0 of 1 earlier findings resolved · '}),
    full(head,{history:'**Since the last review:** 0 of 1 fixed, 1 open'}),
    {...zero,text:zero.text+'\nCritical issue'}, {...zero,text:zero.text.replace('</details>','')},
    {...zero,summary:'<!-- '+zero.summary+' -->'}, {...zero,summary:zero.summary+'\nUnexpected'},
    {...zero,summary:zero.summary.replace('5/5','3/5')}, {...zero,text:zero.text.replace('no blocking issues','blocking issues')},
    full(head,{score:4,count:1}),full(head,{score:4,count:1,locations:'Fixture `../bad.js:4`'})
  ]){
    const r=await simulate({output,runs:[run,failed]});assert.equal(r.blocked,true);assert.equal(r.correctable,false)
  }
  for(const other of [{slug:'fake',id:app.id},{slug:app.slug,id:4}]){
    const r=await simulate({runs:[{...run,app:other}],detail:{app:other}});assert.equal(r.blocked,true);assert.equal(r.correctable,false)
  }
})

test('only a consistent and located P2 can yield an allowlisted structured hint',async()=>{
  const output=full(head,{score:4,count:1,locations:'Untrusted fixture description `src/parser.ts:42`.'})
  const r=await simulate({output});assert.equal(r.blocked,true);assert.equal(r.correctable,true)
  assert.deepEqual(r.hints,[{path:'src/parser.ts',line:42,category:'P2'}]);assert.ok(!JSON.stringify(r).includes('Untrusted'))
  for(const path of ['.github/workflows/main.yml','../src/a.ts','src/a.ts\nextra','src/config.js','src/a.ts:123','src/note;.js']){
    const bad=await simulate({output:full(head,{score:4,count:1,locations:'Fixture `'+path+':1`.'})})
    assert.equal(bad.blocked,true);assert.equal(bad.correctable,false)
  }
})

test('reject a changed latest check, a changed detail or another app reporting under the same name',async()=>{
  const interim={...run,id:2,output:{...zero,title:'Fix check passed: 1 finding fixed · full review queued'}}
  for(const cfg of [{latest:[interim]},{latest:[{...run,output:interim.output}]},
    {runs:[{...run,output:interim.output}]},{detail:{app:{...app,id:2}}},
    {runs:[run,{...run,id:2,app:{slug:'other',id:1}}]},
    {runs:[{...run,id:1,output:zero}],latest:[{...run,id:1,output:{...zero,annotations_count:1}}]}]){
    const r=await simulate(cfg);assert.equal(r.blocked,true);assert.equal(r.correctable,false)
  }
})
test('cross-check history, latest reviewed commit, advisory and non-actionable P2 reports',async()=>{
  const advisory=full(head,{advisory:true})
  for(const output of [{...advisory,text:advisory.text.replace(head,'f'.repeat(40))},
    {...advisory,text:zero.text},{...advisory,summary:zero.summary},
    {...zero,summary:zero.summary.replace('Review 5','0 of 1 earlier findings resolved · Review 5')},
    full(head,{score:4,count:1,locations:'Fixture `src/x.ts:1` and `src/y.ts:2`'}),
    full(head,{score:3,count:2,locations:'Fixture `src/x.ts:1`\nFixture `src/x.ts:1`'}),
    full(head,{score:4,count:1,locations:'0 bugs `src/x.ts:1`'}),
    full(head,{score:4,count:1,locations:'Fixture `src/x.ts:1` or src/y.ts:12'}),
    full(head,{score:4,count:1,locations:'No findings `src/x.ts:1`'})]){
    const r=await simulate({output});assert.equal(r.blocked,true);assert.equal(r.correctable,false);assert.deepEqual(r.hints,[])
  }
  const previous=full(head,{score:4,count:1,review:4,advisory:true,locations:'Fixture without a location.'})
  previous.summary=previous.summary.replace('1 P2 bug','1 P2 bug checked against the code')
    .replace('**No issues found by static checks** —','**Static checks:**')
  previous.text=previous.text.replace('1 issue found.',"1 issue found. They are on this review's page in Graphify, and in the Graphify code review comment on this PR once it posts.")
  for(const output of [full(head,{score:3,count:2,detailCount:0}),previous]){
    const r=await simulate({output});assert.equal(r.blocked,true);assert.equal(r.correctable,false);assert.match(r.graphify[0],/P2/)
  }
})

const ci={...run,id:2,name:'Tests',app:{slug:'github-actions'}}
const failed={...ci,conclusion:'failure'}
const finding=full(head,{score:4,count:1,locations:'Fixture `src/parser.ts:42`.'})

test('only the received repository spelling may differ in ASCII case',async()=>{
  assert.equal((await simulate({repository:'Team/PROJECT'})).blocked,false)
  for(const repository of ['other/project','team/projecT/','team/project ','team/other',42]){
    const r=await simulate({repository})
    assert.equal(r.blocked,true)
    assert.deepEqual(r.calls,['/graphql'])
  }
})

test('combined status prioritizes error/failure over pending, including across pages',async()=>{
  const pending={...status,state:'pending'}, error={id:2,context:'Tests',state:'error'}
  const mismatch=r=>r.reasons.some(s=>s.includes('weicht'))
  for(const [statuses,combined,running] of [
    [[pending],'pending',true],[[error],'failure',false],[[pending,error],'failure',false],
    [[pending,{...error,state:'failure'}],'failure',true],
    [many(status).map(s=>({...s,context:'ci-'+s.id,state:s.id===101?'error':'pending'})),'failure',false]
  ]){
    const r=await simulate({statuses,combined})
    assert.equal(r.blocked,true);assert.equal(r.correctable,false)
    assert.equal(r.pending,running);assert.equal(mismatch(r),false)
  }
  for(const [statuses,combined] of [[[],'success'],[[status],'pending'],[[pending],'success'],[[error],'error'],
    [[{...status,state:'failure'}],'success'],[[pending,error],'pending']]){
    const r=await simulate({statuses,combined,output:finding})
    assert.equal(mismatch(r),true);assert.equal(r.blocked,true);assert.equal(r.correctable,false)
    assert.equal(r.pending,false);assert.equal(r.waiting,false)
  }
})

test('require every configured name exactly once in addition to Graphify',async()=>{
  const requiredChecks=['Tests','build']
  const ok=await simulate({requiredChecks,runs:[run,ci]})
  assert.equal(ok.blocked,false);assert.equal(ok.pending,false);assert.equal(ok.waiting,false)
  assert.equal(ok.calls.filter(path=>path===commit+'/status').length,2);assert.equal(ok.calls.length,7)
  for(const cfg of [{runs:[run]},{runs:[run,{...ci,name:'tests'}]},{runs:[ci]},
    {runs:[run,failed],statuses:[]},{runs:[run],output:finding}]){
    const r=await simulate({requiredChecks,...cfg})
    assert.equal(r.waiting,true);assert.equal(r.pending,false)
    assert.equal(r.blocked,true);assert.equal(r.correctable,false)
  }
  for(const requiredChecks of [[],null,undefined,'build',['build','build'],['Graphify'],[''],[' build'],[5]]){
    const r=await simulate({requiredChecks,output:finding})
    assert.equal(r.blocked,true);assert.equal(r.correctable,false)
    assert.equal(r.pending,false);assert.equal(r.waiting,false)
  }
  assert.equal((await simulate({requiredChecks:[]})).blocked,true)
  for(const runs of [[run,ci,{...ci,id:3}],[run,ci,{...failed,id:3}],[run,ci,{...failed,id:3,name:'build'}]]){
    const r=await simulate({runs,requiredChecks})
    assert.equal(r.blocked,true);assert.equal(r.correctable,false);assert.equal(r.waiting,false)
  }
  assert.equal((await simulate({statuses:[],runs:[run,ci],requiredChecks:['Tests']})).blocked,false)
})

test('only ongoing checks and recognized Graphify interim reports signal pending',async()=>{
  const requiredChecks=['Tests']
  for(const status of ['requested','pending','queued','in_progress','waiting']){
    const r=await simulate({requiredChecks,runs:[run,{...ci,status,conclusion:null}],output:finding})
    assert.equal(r.pending,true);assert.equal(r.waiting,false);assert.equal(r.correctable,false);assert.equal(r.blocked,true)
  }
  for(const title of ['Fix check passed: 1 finding fixed · full review queued',
    'New commits: review starts once pushes stop for 30 minutes']){
    const r=await simulate({requiredChecks,runs:[run,failed],output:{...zero,title}})
    assert.equal(r.pending,true);assert.equal(r.waiting,false);assert.equal(r.blocked,true);assert.equal(r.correctable,false)
  }
  const active={...run,status:'in_progress',conclusion:null}
  const r=await simulate({requiredChecks,runs:[active,ci],detail:active})
  assert.equal(r.pending,true);assert.equal(r.correctable,false);assert.equal(r.blocked,true)
  for(const conclusion of ['neutral','skipped','cancelled','timed_out','stale','action_required','startup_failure',null]){
    const r=await simulate({requiredChecks,runs:[run,{...ci,conclusion}],output:finding})
    assert.equal(r.blocked,true);assert.equal(r.correctable,false);assert.equal(r.pending,false)
  }
  for(const cfg of [{output:{...zero,title:'Unknown'}},{output:full('f'.repeat(40))},
    {statuses:[{...status,state:'error'}],combined:'failure'},{latest:[run]},{changed:true}]){
    const r=await simulate({requiredChecks,runs:[run,failed],...cfg})
    assert.equal(r.blocked,true);assert.equal(r.correctable,false);assert.equal(r.pending,false)
  }
})

test('actionable failures expose stable hashes and only fixed local diagnostic categories',async()=>{
  const names=['Tests','unit tests','eslint','type-check','Custom untrusted instruction','build']
  const statuses=[{...status,state:'failure'}]
  const runs=names.slice(0,-1).map((name,i)=>({...failed,id:i+2,name}))
  for(const checks of [runs,runs.map(c=>({...c,id:c.id+20})).reverse()]){
    const r=await simulate({requiredChecks:names,runs:[run,...checks],statuses,combined:'failure',output:finding})
    assert.equal(r.blocked,true);assert.equal(r.correctable,true)
    assert.deepEqual(r.failures,names.map(name=>createHash('sha256').update(name).digest('hex')).sort())
    assert.deepEqual(r.diagnostics,['build','lint','other','test','types'])
    assert.deepEqual(r.hints,[{path:'src/parser.ts',line:42,category:'P2'}])
  }
  const onlyCI=await simulate({requiredChecks:['build'],statuses,combined:'failure'})
  assert.equal(onlyCI.correctable,true);assert.deepEqual(onlyCI.diagnostics,['build'])
  assert.deepEqual(onlyCI.hints,[])
  const onlyGraph=await simulate({requiredChecks:['build'],output:finding})
  assert.equal(onlyGraph.correctable,true);assert.deepEqual(onlyGraph.failures,[]);assert.deepEqual(onlyGraph.diagnostics,[])
})

test('a replacement commit status at an unchanged PR head invalidates the report',async()=>{
  const r=await simulate({requiredChecks:['build'],late:[{...status,id:9}]})
  assert.equal(r.blocked,true);assert.equal(r.correctable,false);assert.match(r.reasons.join(' '),/Commit-Status/)
})
