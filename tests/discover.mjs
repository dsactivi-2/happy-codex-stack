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
    if(/^\/issues\/\d+$/.test(path)){
      const id=path.slice(8)
      if(opts.errors?.[id])throw Object.assign(Error('private response'),{status:opts.errors[id]})
      return opts.details?.[id]
    }
    bad.push(path)
    throw Error('unexpected endpoint')
  }
  const graphql=async(query,{owner,name,number,after})=>{
    if(`${owner}/${name}`!==repo||!query.startsWith('query ')||query.includes('mutation'))bad.push(query)
    if(query.startsWith('query Approval')){
      const row=rows.find(i=>i.number===number)
      const event={label:{name:'happy:approved'},actor:{login:opts.actor||'maintainer'},createdAt:updated_at}
      return {repository:{nameWithOwner:opts.apiRepo||repo,issue:{number,state:'OPEN',updatedAt:updated_at,
        title:row.title,body:row.body||'',lastEditedAt:opts.edited??null,timelineItems:{nodes:[event]}}}}
    }
    if(!query.includes('closingIssuesReferences'))bad.push(query)
    const items=opts.links||[],offset=Number(after),end=offset+100
    return {repository:{nameWithOwner:opts.apiRepo||repo,pullRequest:{number,state:'OPEN',headRefOid:opts.sha||head,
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
  assert.ok(issues.every(i=>i.reason===''&&!i.prOnly&&!i.manualUnlock&&i.dependencies.length===0))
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
  assert.equal(issues[0].dependencies.length,101)
  assert.deepEqual(issues[0].dependencies[0],{number:99,state:'open'})
  assert.ok(calls.includes('/issues/1/dependencies/blocked_by?per_page=100&page=2'))
  assert.ok((await run([issue(1)],{unavailable:true})).issues[0].reason)
})

test('merge native and textual predecessors, rescan after success and keep explicit blocks',async()=>{
  const tasks=[issue(1,{body:'Depends on #31, #30\nHängt von #31 ab'}),
    issue(2,{body:'Vorgänger: #31',labels:labels('status: blocked')}),
    issue(3,{labels:labels('blockiert')}),issue(4,{body:'Blocked by #30'})]
  function scan(done){
    const predecessor=done?closed(30):issue(30)
    const rows=tasks.map(row=>({...row,issue_dependencies_summary:{blocked_by:done?0:1,total_blocked_by:1}}))
    const blockers=Object.fromEntries(rows.map(row=>[row.number,[predecessor]]))
    return run(rows,{blockers,details:{31:closed(31)}})
  }
  const first=await scan(false)
  assert.ok(first.issues.every(i=>i.reason&&!i.manualUnlock&&!i.prOnly))
  assert.deepEqual(first.issues[0].dependencies,[{number:30,state:'open'},{number:31,state:'completed'}])
  assert.ok(first.calls.includes('/issues/1/dependencies/blocked_by?per_page=100&page=1'))
  const second=await scan(true)
  assert.deepEqual(second.issues.map(i=>[i.number,!i.reason,i.manualUnlock]),
    [[1,true,false],[2,false,true],[3,false,true],[4,true,false]])
  assert.deepEqual(second.issues[0].dependencies,[{number:30,state:'completed'},{number:31,state:'completed'}])
  assert.equal(second.calls.filter(p=>p==='/issues/31').length,1)
  assert.ok(second.issues.filter(i=>i.manualUnlock).every(i=>/manuell/.test(i.reason)&&!i.prOnly))
  assert.deepEqual(tasks[1].labels,labels('status: blocked'))
})

test('manual review needs success, permission, a clear block and no other exclusion',async()=>{
  const cases=[{body:null},{locked:true},{active_lock_reason:'resolved'},{assignee:{}},{assignees:[{}]},
    {author_association:'NONE'},{title:'WIP'},{title:'Entscheidung offen'},{title:'On hold'},
    {labels:labels('blocked','p0','p1')},{labels:labels('blocked','manual only')},
    {labels:labels('blocked','gesperrt')},{labels:labels('blocked','do not start')},
    {body:'Depends on #51\nDepends on other/project#7'},{body:'Depends on #51\nErst wenn genehmigt'},
    {body:'Depends on #51\nBlocked by #99 or #88'}, {title:'Explizit gesperrt'},
    {issue_dependencies_summary:{blocked_by:0,total_blocked_by:1}},{}]
  const rows=cases.map((f,i)=>issue(i+1,{labels:labels('blocked'),body:'Depends on #51',...f}))
  const {issues,calls}=await run(rows,{details:{51:closed(51)},prs:[pr(101,`issue-${rows.length}`)]})
  for(const item of issues)assert.ok(item.reason&&!item.manualUnlock&&!item.prOnly,`#${item.number}`)
  assert.deepEqual(issues.find(i=>i.number===2).dependencies,[{number:51,state:'completed'}])
  assert.deepEqual(calls.filter(p=>/^\/issues\/\d+$/.test(p)),['/issues/51'])
})

test('closed is not proof of completion, and missing, inaccessible and foreign data stay distinct',async()=>{
  const details={20:{...closed(20),state_reason:'not_planned'},21:{...closed(21),state_reason:'duplicate'},
    22:{...closed(22),state_reason:null},23:{...closed(23),state_reason:undefined},
    24:{...closed(24),pull_request:{}},25:{...closed(25),repository_url:repository_url+'-else'},26:closed(99)}
  const errors={27:404,28:403,29:500}
  const states=['failed','failed','unknown','unknown','unknown','unknown','unknown','missing','unknown','unknown','missing']
  const rows=states.map((state,i)=>issue(i+1,{labels:labels('blocked'),body:`Depends on #${20+i}`}))
  const {issues}=await run(rows,{details,errors})
  for(const [i,item] of issues.entries()){
    assert.deepEqual(item.dependencies,[{number:20+i,state:states[i]}])
    assert.ok(item.reason&&!item.manualUnlock&&!item.prOnly)
    assert.doesNotMatch(item.reason,/private response/)
  }
  assert.match(issues[0].reason,/ohne Erfolg/)
  assert.match(issues[7].reason,/nicht gefunden/)
})

test('mixed cycles include self-links and exclude edges leading into or out of the cycle',async()=>{
  const rows=[issue(1,{body:'Depends on #2, #5'}),issue(2),issue(3,{body:'Blockiert durch #1'}),
    issue(4,{body:'Depends on #3'}),issue(5),issue(6,{body:'Depends on #6'}),issue(7,{body:'Depends on #1',locked:true})]
  const {issues}=await run(rows,{blockers:{2:[issue(3)]}})
  assert.deepEqual(issues.map(i=>i.dependencies.map(d=>d.state)),
    [['cycle','open'],['cycle'],['cycle'],['open'],[],['cycle'],['open']])
  assert.deepEqual(issues.filter(i=>/zyklus/.test(i.reason)).map(i=>i.number),[1,2,3,6])
  assert.deepEqual(issues.filter(i=>!i.reason).map(i=>i.number),[5])
  assert.ok(issues.every(i=>!i.manualUnlock))
})

test('reject stale native quantities, contrary open inventory, failed and ambiguous native closures',async()=>{
  const rows=[issue(1,{issue_dependencies_summary:{blocked_by:1,total_blocked_by:1}}),
    issue(2),issue(3),issue(4),issue(5),issue(6,{issue_dependencies_summary:{blocked_by:0,total_blocked_by:0}})]
  const {issues,calls}=await run(rows,{blockers:{1:[closed(21)],2:[closed(6)],
    3:[{...closed(23),state_reason:null}],4:[{...closed(24),state_reason:'not_planned'}],
    5:[{...closed(25),repository_url:'https://api.github.com/repos/other/project'}]}})
  assert.deepEqual(issues.filter(i=>!i.reason).map(i=>i.number),[6])
  assert.deepEqual(issues.slice(1,5).map(i=>i.dependencies[0].state),['unknown','unknown','failed','unknown'])
  assert.ok(!calls.some(p=>p.startsWith('/issues/6/')))
})

test('conflicting observations invalidate every dependent regardless of scan order',async()=>{
  const rows=[issue(1,{body:'Depends on #20'}),issue(2),issue(3,{labels:labels('blocked')})]
  const opts={details:{20:closed(20)},blockers:{2:[issue(20)],3:[closed(20)]}}
  for(const order of [rows,[...rows].reverse()]){
    const {issues}=await run(order,opts)
    assert.ok(issues.every(i=>i.reason&&!i.manualUnlock&&i.dependencies[0].state==='unknown'))
  }
})

test('ignore release suffixes and UUID fragments but recognize issue branches and explicit markers',async()=>{
  const branches=['release-2024','happy/issues/17-90123456-5678-4012-8234-901234567890',
    'feature/12-title','topic/gh-13','bugfix-ticket14','fix/issue-15-title','topic/issue16']
  const rows=[12,13,14,15,16,17,2024,5678,4012,8234,90123456].map(n=>issue(n))
  const {prs,issues}=await run(rows,{prs:branches.map((branch,i)=>pr(100+i,branch))})
  assert.deepEqual(prs.map(p=>p.issues),[[],[17],[12],[13],[14],[15],[16]])
  assert.deepEqual(issues.filter(i=>i.prOnly).map(i=>i.number),[12,13,14,15,16,17])
})

test('case-insensitive API identity never admits a different repository',async()=>{
  const apiRepo='TEAM/Project',url=`https://api.github.com/repos/${apiRepo}`
  const rows=[issue(1,{author_association:'NONE',labels:labels('happy:approved'),repository_url:url,body:'Depends on #20'}),issue(2)]
  const pull=pr(30,'topic',apiRepo);pull.base.repo.full_name=apiRepo
  const opts={role:'admin',apiRepo,details:{20:{...closed(20),repository_url:url}},prs:[pull],links:[link(2,apiRepo)]}
  const {issues,prs}=await run(rows,opts)
  assert.equal(issues[0].reason,'');assert.ok(issues[1].prOnly&&prs[0].sameRepo)
  await assert.rejects(run(rows,{...opts,apiRepo:'other/project'}))
  assert.ok((await run(rows,{...opts,prs:[],apiRepo:'other/project'})).issues[0].reason)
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

test('release version segments do not reserve tickets but explicit issue references still count',async()=>{
  const rows=[17,18,19,1109,2024].map(n=>issue(n))
  const pulls=[pr(300,'release/2024'),pr(301,'release/2024.1'),pr(302,'feat/1109-title'),
    pr(303,'happy/issues/17-90123456-5678-4012-8234-901234567890'),
    pr(304,'release/2024.1/issue-18'),{...pr(305,'Release/2024'),body:'Closes #19'}]
  const {prs,issues}=await run(rows,{prs:pulls})
  assert.deepEqual(prs.map(p=>p.issues),[[],[],[1109],[17],[18],[19]])
  assert.equal(issues.find(i=>i.number===2024).reason,'')
  assert.deepEqual(issues.filter(i=>i.prOnly).map(i=>i.number),[17,18,19,1109])
})

test('bare numbers, version and date segments never create implicit issue links',async()=>{
  const branches=['2024','123-login','feature/2024','fix/123','topic/fix16','release/2024','release/2024.1',
    'release/2024-title','any/2024/other','any/123/other','any/123-title','folder/feat/123-login',
    'feat/2024.1','feature/12.3.4','fix/2.0','feature/2024-01-15','feat/123-456',
    'feat/123-','feature/123-login/2024','misc/issue-12.3','topic/gh-12.3','misc/#12.3']
  const {prs,issues}=await run([2,12,123,2024].map(n=>issue(n)),{prs:branches.map((branch,i)=>pr(500+i,branch))})
  assert.deepEqual(prs.filter(p=>p.issues.length).map(p=>p.branch),[])
  assert.ok(issues.every(i=>!i.reason&&!i.prOnly))
})

test('typed descriptive branches and explicit numeric GitHub issue markers remain linked',async()=>{
  const cases=[['feat/1109-issue-automation',1109],['feature/12-login',12],['fix/13-login',13],
    ['bugfix/14-api-v2',14],['hotfix/15-login',15],['topic/16-ui',16],['happy/issues/17-90123456-5678-4012-8234-901234567890',17],
    ['gh-18',18],['topic/GH-19',19],['#20',20],['issue/21',21],['refs/issues/22',22],['feat/#23-login',23],
    ['release/2024.1/issue-24',24],['feature/2024/gh-25',25],['ticket-26',26],['aufgabe-27',27]]
  const {prs,issues}=await run(cases.map(([,n])=>issue(n)),{prs:cases.map(([branch],i)=>pr(600+i,branch))})
  assert.deepEqual(prs.map(p=>p.issues),cases.map(([,n])=>[n]))
  assert.ok(issues.every(i=>i.prOnly))
})
