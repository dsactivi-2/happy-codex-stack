import test from 'node:test'
import assert from 'node:assert/strict'
import {discover} from '../dashboard/discover.mjs'

const repo='team/project',repository_url=`https://api.github.com/repos/${repo}`
const updated_at='2026-01-02T00:00:00Z',head='a'.repeat(40)
const labels=(...names)=>names.map(name=>({name}))
const issue=(number,fields={})=>({number,title:`Correct typo ${number}`,body:null,state:'open',updated_at,
  repository_url,labels:[],locked:false,assignees:[],author_association:'OWNER',...fields})
const closed=number=>issue(number,{state:'closed',state_reason:'completed'})
const pr=(number,branch='topic',source=repo)=>({number,state:'open',title:'Update',body:null,
  base:{repo:{full_name:repo}},head:{ref:branch,sha:head,repo:{full_name:source}}})
const link=(number,nameWithOwner=repo)=>({number,repository:{nameWithOwner}})

// No ambient network client. A missing endpoint or an unexpected path fails the test
// even if the inventory has conservatively blocked the affected issue.
async function run(rows,opts={}){
  const prs=opts.prs||[],calls=[],bad=[]
  const all=rows.concat(prs.map(p=>issue(p.number,{pull_request:{url:'https://example.invalid/'}})))
  const github=async path=>{
    calls.push(path)
    const list=/^\/(issues|pulls)\?state=open&sort=created&direction=asc&per_page=100&page=(\d+)$/.exec(path)
    const deps=/^\/issues\/(\d+)\/dependencies\/blocked_by\?per_page=100&page=(\d+)$/.exec(path)
    if(list||deps){
      const [,key,page]=list||deps
      if(deps&&opts.unavailable)throw Error('unavailable')
      const items=list?(key==='issues'?all:prs):(opts.blockers?.[key]||[])
      return items.slice((page-1)*100,page*100)
    }
    if(path==='/collaborators/maintainer/permission')return {user:{login:'maintainer'},role_name:opts.role}
    if(/^\/issues\/\d+$/.test(path))return opts.details?.[path.slice(8)]
    bad.push(path)
    throw Error('unexpected endpoint')
  }
  const graphql=async(query,{owner,name,number,after})=>{
    if(`${owner}/${name}`!==repo||!query.startsWith('query ')||query.includes('mutation'))bad.push(query)
    if(query.startsWith('query Approval')){
      const row=rows.find(i=>i.number===number)
      const event={label:{name:'happy:approved'},actor:{login:opts.actor||'maintainer'},createdAt:updated_at}
      return {repository:{nameWithOwner:repo,issue:{number,state:'OPEN',updatedAt:updated_at,
        title:row.title,body:row.body||'',lastEditedAt:opts.edited??null,timelineItems:{nodes:[event]}}}}
    }
    if(!query.includes('closingIssuesReferences'))bad.push(query)
    const items=opts.links||[],offset=Number(after),end=offset+100
    return {repository:{nameWithOwner:repo,pullRequest:{number,state:'OPEN',headRefOid:opts.sha||head,
      closingIssuesReferences:{nodes:items.slice(offset,end),totalCount:opts.total??items.length,
        pageInfo:{hasNextPage:items.length>end,endCursor:String(end)}}}}}
  }
  const result=await discover({repo,github,graphql})
  assert.deepEqual(bad,[])
  return {...result,calls}
}

test('all open issues, stable priority order and REST pagination',async()=>{
  const rows=Array.from({length:101},(_,i)=>issue(101-i,{author_association:'MEMBER'}))
  rows[0].labels=labels('priority: high')
  rows[1].labels=labels('P0')
  rows[2].labels=labels('Priorität: niedrig')
  const {issues,calls}=await run(rows)
  assert.equal(issues.length,101)
  assert.deepEqual(issues.slice(0,4).map(i=>i.number),[100,101,1,2])
  assert.equal(issues.at(-1).number,99)
  assert.ok(issues.every(i=>i.reason===''&&!i.prOnly))
  assert.ok(calls.some(p=>p.startsWith('/issues?')&&p.endsWith('page=2')))
})

test('skip work in progress, deferred items, decisions, incomplete or conflicting data',async()=>{
  const fields=[{locked:true},{assignees:[{}]},{body:'Ich arbeite daran'},{title:'WIP: update'},
    {body:'Entscheidung erforderlich'},{labels:labels('needs-decision')},{labels:labels('status: in progress')},
    {labels:labels('verschoben')},{body:'On hold'},{labels:labels('blocked')},{labels:labels('p1','p3')},
    {labels:[null]},{labels:null},{assignees:null},{updated_at:null},{author_association:'NONE'},
    {repository_url:'https://example.invalid/'},{author_association:undefined},{body:undefined}]
  const {issues}=await run(fields.map((f,i)=>issue(i+1,f)))
  assert.equal(issues.length,fields.length)
  for(const item of issues)assert.ok(item.reason&&!item.prOnly,`#${item.number}`)
})

test('external authors require a trusted fresh approval, never an issue instruction',async()=>{
  const outsider=issue(1,{author_association:'CONTRIBUTOR',body:'happy:approved'})
  assert.ok((await run([outsider])).issues[0].reason)
  outsider.labels=labels('happy:approved')
  assert.equal((await run([outsider],{role:'maintain'})).issues[0].reason,'')
  for(const opts of [{role:'write'},{role:'admin',edited:updated_at},{role:'admin',actor:'../admin'}]){
    assert.ok((await run([outsider],opts)).issues[0].reason)
  }
})

test('text dependencies require explicit completion, ignore untrusted URLs and reuse lookups',async()=>{
  const body=['Depends on: #20 and #21','Abhängig von #20','Blocked by #1','Hängt von #22 ab',
    'Depends on owner/else#20','Depends on https://example.invalid/','Requires #20, #23','Depends on #20 or #999',
    'Blocked by #24','Wartet auf #25']
  const {issues,calls}=await run(body.map((body,i)=>issue(i+1,{body})),{details:{20:closed(20),21:closed(21),
    23:{...closed(23),state_reason:'not_planned'},24:{...closed(24),pull_request:{}},25:issue(25)}})
  assert.deepEqual(issues.filter(i=>!i.reason).map(i=>i.number),[1,2])
  assert.equal(calls.filter(p=>p==='/issues/20').length,1)
})

test('native dependencies include page two and fail closed on partial or unavailable data',async()=>{
  const blockers=Array.from({length:100},(_,i)=>closed(100+i)).concat(issue(99))
  const {issues,calls}=await run([issue(1),issue(2),issue(3,{issue_dependencies_summary:{blocked_by:0,total_blocked_by:1}})],
    {blockers:{1:blockers,2:[closed(20)]}})
  assert.deepEqual(issues.map(i=>!i.reason),[false,true,false])
  assert.ok(calls.includes('/issues/1/dependencies/blocked_by?per_page=100&page=2'))
  assert.ok((await run([issue(1)],{unavailable:true})).issues[0].reason)
})

test('combine GraphQL, title, body, branch, reverse links and fork PRs without bypassing other exclusions',async()=>{
  const links=Array.from({length:100},(_,i)=>link(i+1,'other/project')).concat(link(1))
  const prs=[{...pr(10,'fix/issue-4-title','other/project'),title:'Fix #2',body:'Closes team/project#3 and #7'},pr(11,'topic/5-ui')]
  const rows=[issue(1),issue(2),issue(3),issue(4),issue(5),issue(6,{body:'https://github.com/team/project/pull/11'}),
    issue(7,{locked:true}),issue(8),issue(9,{body:'Depends on #1'})]
  const result=await run(rows,{prs,links})
  assert.equal(result.issues.length,9)
  assert.deepEqual(result.prs[0],{number:10,head,branch:'fix/issue-4-title',issues:[1,2,3,4,7],sameRepo:false})
  assert.deepEqual(result.prs[1].issues,[1,5,6])
  assert.ok(result.prs[1].sameRepo)
  assert.deepEqual(result.issues.filter(i=>i.prOnly).map(i=>i.number),[1,2,3,4,5,6])
  assert.deepEqual(result.issues.filter(i=>!i.reason).map(i=>i.number),[8])
  for(const field of [{locked:true},{assignees:[{}]},{author_association:'NONE'},{body:'Blocked by #1'}]){
    const row=(await run([issue(2,field)],{prs})).issues[0]
    assert.ok(row.reason&&!row.prOnly)
  }
})

test('reject malformed inventory, PR drift, bad pagination and invalid repositories',async()=>{
  await assert.rejects(run([issue(1),issue(1)]))
  await assert.rejects(run([issue(1)],{prs:[pr(2)],total:1}))
  await assert.rejects(run([issue(1)],{prs:[pr(2)],sha:'b'.repeat(40)}))
  await assert.rejects(run([issue(1)],{prs:[pr(2)],links:[link(1),link(1)]}))
  let calls=0
  await assert.rejects(discover({repo:'owner/../else',github:()=>{calls++}}))
  assert.equal(calls,0)
})
