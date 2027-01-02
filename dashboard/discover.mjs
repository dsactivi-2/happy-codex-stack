// Read-only inventory. The caller owns credentials, deadlines and redirect policy.
const closingQuery=`query Closing($owner:String!, $name:String!, $number:Int!, $after:String) {
  repository(owner:$owner, name:$name) {
    nameWithOwner
    pullRequest(number:$number) {
      number state headRefOid
      closingIssuesReferences(first:100, after:$after) {
        totalCount nodes { number repository { nameWithOwner } } pageInfo { hasNextPage endCursor }
      }
    }
  }
}`
const approvalQuery=`query Approval($owner:String!, $name:String!, $number:Int!) {
  repository(owner:$owner, name:$name) {
    nameWithOwner
    issue(number:$number) {
      number state updatedAt lastEditedAt title body
      timelineItems(last:1, itemTypes:[LABELED_EVENT]) {
        nodes { ... on LabeledEvent { createdAt actor { login } label { name } } }
      }
    }
  }
}`
const approval='happy:approved'
const validNumber=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647
const text=s=>typeof s==='string'&&s.trim().length>0
const login=s=>text(s)&&/^[a-z0-9][a-z0-9-]{0,38}$/i.test(s)
const project=s=>text(s)&&/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][\w.-]{0,99}$/i.test(s)&&!s.includes('..')
const same=(a,b)=>text(a)&&a.toLowerCase()===b.toLowerCase()
const time=s=>text(s)&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s)&&Number.isFinite(Date.parse(s))
const validBody=body=>body===null||typeof body==='string'
const ensure=ok=>{if(!ok)throw Error('GitHub-Daten unvollständig oder widersprüchlich')}
const local=(row,repo)=>same(row.repository_url,'https://api.github.com/repos/'+repo)
const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/[\s_:–—-]+/gu,' ').trim()

async function pages(github,path){
  const rows=[],seen=new Set()
  for(let page=1;page<=1000;page++){
    const batch=await github(`${path}${path.includes('?')?'&':'?'}per_page=100&page=${page}`)
    ensure(Array.isArray(batch)&&batch.length<=100)
    for(const row of batch){
      ensure(validNumber(row?.number)&&!seen.has(row.number))
      seen.add(row.number)
      rows.push(row)
    }
    if(batch.length<100)return rows
  }
  throw Error('GitHub-Seitenlimit erreicht')
}

function references(value,repo){
  const refs=new Set()
  for(const match of value.matchAll(/(?:([\w.-]{1,39}\/[\w.-]{1,100}))?#(\d+)\b|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)\b|\b(?:issue|ticket|aufgabe)\s*[-:]?\s*(\d+)\b/gi)){
    const [,slug,n,urlSlug,id,plain]=match
    if(!slug&&!urlSlug||same(slug||urlSlug,repo))refs.add(Number(n||id||plain))
  }
  return refs
}

async function readPull(repo,pr,graphql){
  const {number,title,body}=pr,head=pr.head?.sha,branch=pr.head?.ref,source=pr.head?.repo
  ensure(pr.state==='open'&&same(pr.base?.repo?.full_name,repo)&&text(title)&&validBody(body))
  ensure(text(head)&&/^[a-f0-9]{40}$/.test(head)&&text(branch)&&(source===null||project(source?.full_name)))
  const issues=references(`${title}\n${body||''}\n${branch}`,repo)
  for(const m of branch.matchAll(/(?:^|[\/_.-])(?:issue|fix|gh|ticket)?(\d+)(?=$|[\/_.-])/gi))issues.add(Number(m[1]))
  const [owner,name]=repo.split('/'),seen=new Set(),cursors=new Set()
  let after=null,total
  do {
    const {repository}=await graphql(closingQuery,{owner,name,number,after})
    const pull=repository?.pullRequest
    ensure(same(repository?.nameWithOwner,repo)&&pull?.number===number&&pull.state==='OPEN'&&pull.headRefOid===head)
    const {nodes,pageInfo,totalCount}=pull.closingIssuesReferences
    total??=totalCount
    ensure(Number.isSafeInteger(total)&&total>=0&&total===totalCount&&Array.isArray(nodes)&&nodes.length<=100)
    for(const item of nodes){
      const slug=item.repository?.nameWithOwner
      ensure(project(slug)&&validNumber(item.number))
      const key=slug.toLowerCase()+'#'+item.number
      ensure(!seen.has(key))
      seen.add(key)
      if(same(slug,repo))issues.add(item.number)
    }
    ensure(seen.size<=total&&pageInfo.hasNextPage===(seen.size<total))
    if(!pageInfo.hasNextPage)break
    after=pageInfo.endCursor
    ensure(nodes.length&&text(after)&&!cursors.has(after)&&cursors.size<1000)
    cursors.add(after)
  }while(true)
  return {number,head,branch,issues:[...issues].filter(validNumber),sameRepo:same(source?.full_name,repo)}
}

async function approved(issue,{repo,github,graphql}){
  if(['OWNER','MEMBER','COLLABORATOR'].includes(issue.author_association))return true
  if(!issue.labels.some(label=>label.name===approval))return false
  const [owner,name]=repo.split('/')
  const {repository}=await graphql(approvalQuery,{owner,name,number:issue.number})
  const current=repository?.issue
  ensure(same(repository?.nameWithOwner,repo)&&current?.number===issue.number&&current.state==='OPEN'&&
    current.updatedAt===issue.updated_at&&current.title===issue.title&&current.body===(issue.body||''))
  const events=current.timelineItems.nodes
  ensure(Array.isArray(events)&&events.length===1)
  const event=events[0],actor=event.actor?.login
  if(event.label?.name!==approval||!login(actor)||!time(event.createdAt)||event.createdAt!==current.updatedAt)return false
  if(current.lastEditedAt!==null&&(!time(current.lastEditedAt)||current.lastEditedAt>=event.createdAt))return false
  const rights=await github(`/collaborators/${actor}/permission`)
  return same(rights.user?.login,actor)&&['maintain','admin'].includes(rights.role_name)
}

const ranks=[/^(?:p ?0|critical|urgent|kritisch|dringend)$/, /^(?:p ?1|high|hoch)$/, /^(?:p ?2|medium|normal|mittel)$/, /^(?:p ?3|low|niedrig)$/, /^(?:p ?4|lowest|sehr niedrig)$/]
function priorities(labels){
  const values=new Set()
  for(const label of labels){
    const value=label.replace(/^(?:priority|priorität|prio) /,'')
    const rank=value!==label&&/^[0-4]$/.test(value)?Number(value):ranks.findIndex(re=>re.test(value))
    if(rank>=0)values.add(rank)
    else if(value!==label||/^p\s*\d/.test(value))values.add(-1)
  }
  return {priority:[...values].find(n=>n>=0)??2,ambiguous:values.has(-1)||values.size>1}
}

const inProgress=/\b(?:wip|in progress|in review|in arbeit|in bearbeitung|in umsetzung|in prüfung|work in progress|work started|in development|under review|in entwicklung|pr exists|pull request offen|working on|being worked on|assigned|zugewiesen|bereits übernommen|ich arbeite|ich übernehme|claimed|pr open|open pr|pr offen)\b/
const decision=/\b(?:decision|needs? (?:input|approval|info|discussion|triage|clarification|design|feedback|review)|awaiting approval|rfc|tbd|discussion|question|needs more information|awaiting feedback|needs maintainer|entscheidung\w*|rückfrage\w*|klärungsbedarf|klärung|freigabe (?:fehlt|nötig|erforderlich)|diskussion|zu klären|unklar)\b/
const stopped=/\b(?:blocked|blocker|blockiert\w*|gesperrt|locked|paused|pausiert|on hold|hold|deferred|postponed|verschoben|zurückgestellt|vertagt|aufgeschoben|später|defer|later|suspended|stalled|warten auf|not now|nicht jetzt|won’t fix|won't fix|do not (?:start|work|implement|automate)|nicht (?:starten|bearbeiten|umsetzen|automatisieren)|wontfix|wont fix|duplicate|duplikat|invalid|ungültig|not planned|not ready|nicht bereit|no bot|no automation|manual only|nur manuell|waiting|wartend|pending|backlog only)\b/
const dependency=/\b(?:depends? on|dependent on|dependencies|dependency|blocked by|requires?|prerequisites?|waiting for|abhängig von|abhängigkeit(?:en)?|hängt ab von|blockiert (?:durch|von)|benötigt|voraussetzung(?:en)?|wartet auf|erst nach|after(?= #)|nach(?= #))\b/

// Only a whole declaration of local references can be proven resolved. Never
// infer completion from absence in the open list, or follow a link in prose.
function classify(labels,content){
  const refs=new Set()
  for(const [label,lines] of [[true,labels],[false,content.split(/\r?\n/)]])for(const raw of lines){
    const line=normalize(raw.replace(/[*`]/g,''))
    if(inProgress.test(line))return {reason:'In Arbeit'}
    if(decision.test(line))return {reason:'Entscheidung offen'}
    const marker=line.match(dependency)
    if(marker){
      const rest=line.slice(marker[0].length).trim()
      if(label||marker.index!==0||!/^#\d+(?:(?: *, *| +(?:and|und) +| +)#\d+)*\.?$/.test(rest))return {reason:'Abhängigkeit unklar'}
      for(const id of rest.matchAll(/#(\d+)/g))refs.add(Number(id[1]))
    }else if(stopped.test(line))return {reason:'Gesperrt oder verschoben'}
    else if(/\b(?:hängt von|erst wenn|erst ab|depends|dependent upon|blocked until|after issue|nach issue|blockierung|abhängig|abhängigkeits\w+|blocked on|waiting on)\b/.test(line))return {reason:'Abhängigkeit unklar'}
  }
  return {refs}
}

const resolved=(row,repo)=>local(row,repo)&&!row.pull_request&&row.state==='closed'&&
  (row.state_reason===null||row.state_reason==='completed')
async function checkIssue(issue,ctx,labels,ambiguous){
  const {repo,github,open,closed}=ctx
  if(!local(issue,repo)||(issue.state_reason!=null&&issue.state_reason!=='reopened')||!time(issue.updated_at)||!text(issue.title)||!validBody(issue.body)||
    !Array.isArray(issue.assignees)||issue.labels.length!==labels.length||typeof issue.locked!=='boolean')return 'Angaben unvollständig'
  if(issue.locked||issue.active_lock_reason!=null)return 'Gesperrt'
  if(issue.assignees.length||issue.assignee!=null)return 'Zugewiesen'
  const content=`${issue.title}\n${issue.body||''}`
  if(ambiguous)return 'Priorität unklar'
  const {reason,refs}=classify(labels,content)
  if(reason)return reason
  if(!await approved(issue,ctx))return 'Freigabe fehlt'
  for(const n of refs){
    if(!validNumber(n)||open.has(n))return 'Abhängigkeit offen'
    if(!closed.has(n)){
      const row=await github(`/issues/${n}`)
      ensure(row?.number===n)
      closed.set(n,resolved(row,repo))
    }
    if(!closed.get(n))return 'Abhängigkeit unklar'
  }
  const summary=issue.issue_dependencies_summary
  if(summary!==undefined){
    ensure(Number.isSafeInteger(summary?.blocked_by)&&summary.blocked_by>=0&&
      Number.isSafeInteger(summary.total_blocked_by)&&summary.total_blocked_by>=summary.blocked_by)
    if(summary.blocked_by)return 'Abhängigkeit offen'
    if(!summary.total_blocked_by)return ''
  }
  const blockers=await pages(github,`/issues/${issue.number}/dependencies/blocked_by`)
  if(summary)ensure(summary.total_blocked_by===blockers.length)
  for(const blocker of blockers){
    if(blocker.state==='open')return 'Abhängigkeit offen'
    if(open.has(blocker.number)||!resolved(blocker,repo))return 'Abhängigkeit unklar'
  }
  return ''
}

export async function discover({repo,github,graphql}){
  ensure(project(repo)&&typeof github==='function')
  const options='?state=open&sort=created&direction=asc'
  const rows=await pages(github,'/issues'+options),pullRows=await pages(github,'/pulls'+options)
  const open=new Set(rows.map(row=>row.number)),pulls=new Set(pullRows.map(pr=>pr.number))
  const issues=[],prs=[],linked=new Set(),closed=new Map()
  // The issues endpoint also lists PRs. Refuse an inconsistent snapshot.
  for(const row of rows){
    ensure(row.state==='open'&&Boolean(row.pull_request)===pulls.has(row.number))
    if('pull_request' in row)ensure(row.pull_request&&typeof row.pull_request==='object')
  }
  for(const row of pullRows){
    ensure(open.has(row.number))
    const pr=await readPull(repo,row,graphql)
    for(const id of pr.issues)linked.add(id)
    prs.push(pr)
  }
  const ctx={repo,github,graphql,open,closed}
  const byNumber=new Map(prs.map(pr=>[pr.number,pr]))
  for(const row of rows){
    if(row.pull_request)continue
    const labels=Array.isArray(row.labels)?row.labels.filter(l=>text(l?.name)).map(l=>normalize(l.name)):[]
    const {priority,ambiguous}=priorities(labels)
    let reason='Angaben unvollständig'
    try {
      if(Array.isArray(row.labels))reason=await checkIssue(row,ctx,labels,ambiguous)
    }catch{reason='Prüfung unvollständig'}
    const title=text(row.title)?row.title:'',body=validBody(row.body)?row.body??'':''
    for(const id of references(`${title}\n${body}`,repo)){
      const pr=byNumber.get(id)
      if(pr&&!pr.issues.includes(row.number)){
        pr.issues.push(row.number)
        linked.add(row.number)
      }
    }
    const prOnly=!reason&&linked.has(row.number)
    issues.push({number:row.number,title,body,updated_at:time(row.updated_at)?row.updated_at:'',priority,
      reason:prOnly?'Offener PR':reason,prOnly})
  }
  for(const pr of prs)pr.issues.sort((a,b)=>a-b)
  issues.sort((a,b)=>a.priority-b.priority||a.number-b.number)
  return {issues,prs}
}
