import {createHash} from 'node:crypto'
import {classify} from './graphify.mjs'
// All URLs are constructed locally. Even GitHub-supplied pagination and report
// links must never receive the bearer token.
const query = `query Review($owner:String!, $name:String!, $number:Int!,
  $reviews:String, $threads:String, $getReviews:Boolean!, $getThreads:Boolean!) {
  repository(owner:$owner, name:$name) {
    nameWithOwner
    pullRequest(number:$number) {
      headRefOid state isDraft reviewDecision
      reviewRequests(first:1) { totalCount }
      pending:reviews(first:1, states:[PENDING]) { totalCount }
      latestOpinionatedReviews(first:100, after:$reviews) @include(if:$getReviews) {
        totalCount nodes { id state } pageInfo { hasNextPage endCursor }
      }
      reviewThreads(first:100, after:$threads) @include(if:$getThreads) {
        totalCount nodes { id isResolved } pageInfo { hasNextPage endCursor }
      }
    }
  }
}`

function ensure(ok){ if(!ok) throw Error() }
const count = n => Number.isSafeInteger(n) && n>=0
const label = s => typeof s==='string' && s.trim().length>0
const graphify = s => /\bgraphify\b/i.test(s)
const running = new Set(['pending','requested','queued','in_progress','waiting'])

function combinedState(statuses){
  if(statuses.some(s=>s.state==='failure'||s.state==='error'))return 'failure'
  if(!statuses.length||statuses.some(s=>s.state==='pending'))return 'pending'
  return 'success'
}

function diagnostic(name){
  if(/\b(types?|type[ -]?checking|type[ -]?check|tsc|mypy|pyright)\b/i.test(name))return 'types'
  if(/\b(lint|eslint|pylint|stylelint|ruff|prettier)\b/i.test(name))return 'lint'
  if(/\b(tests?|pytest|jest|vitest|e2e)\b/i.test(name))return 'test'
  if(/\b(build|compile|package|bundle)\b/i.test(name))return 'build'
  return 'other'
}

function connection(){
  const ids=new Set(), cursors=new Set()
  let total
  return {
    cursor:null, more:true,
    read({nodes,totalCount,pageInfo}){
      total??=totalCount
      ensure(count(total) && total===totalCount && Array.isArray(nodes) && nodes.length<=100)
      for(const {id} of nodes){
        ensure(label(id) && !ids.has(id))
        ids.add(id)
      }
      this.more=pageInfo.hasNextPage
      ensure(ids.size<=total && this.more===(ids.size<total))
      if(this.more){
        this.cursor=pageInfo.endCursor
        ensure(nodes.length && label(this.cursor) && !cursors.has(this.cursor))
        cursors.add(this.cursor)
      }
      return nodes
    }
  }
}

// Missing reviewDecision alone is ambiguous. GitHub explicitly returns null
// when there is no review rule, so also inspect individual opinions and requests.
async function pull(api,repo,number){
  const [owner,name]=repo.split('/')
  const opinions=connection(), threads=connection()
  let snapshot, changes=0, unresolved=0
  do {
    const response=await api('/graphql',{query,variables:{owner,name,number,
      reviews:opinions.cursor,threads:threads.cursor,getReviews:opinions.more,getThreads:threads.more}})
    const received=response.data.repository.nameWithOwner
    ensure(!('errors' in response) && typeof received==='string' && /^[a-z\d_./-]+$/i.test(received) &&
      received.toLowerCase()===repo.toLowerCase())
    const pr=response.data.repository.pullRequest
    const {headRefOid:head,state,isDraft,reviewDecision:decision}=pr
    const requests=pr.reviewRequests.totalCount, pending=pr.pending.totalCount
    ensure(typeof head==='string' && /^[a-f0-9]{40}$/.test(head) && count(requests) && count(pending))
    ensure(['OPEN','CLOSED','MERGED'].includes(state) && typeof isDraft==='boolean')
    ensure([null,'APPROVED','CHANGES_REQUESTED','REVIEW_REQUIRED'].includes(decision))
    const current={head,state,isDraft,decision,requests,pending}
    snapshot??=current
    ensure(Object.keys(snapshot).every(key=>snapshot[key]===current[key]))
    if(opinions.more)for(const item of opinions.read(pr.latestOpinionatedReviews)){
      ensure(['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(item.state))
      if(item.state==='CHANGES_REQUESTED')changes++
    }
    if(threads.more)for(const item of threads.read(pr.reviewThreads)){
      ensure(typeof item.isResolved==='boolean')
      if(!item.isResolved)unresolved++
    }
  } while(opinions.more || threads.more)
  const required=['CHANGES_REQUESTED','REVIEW_REQUIRED'].includes(snapshot.decision)
  return {...snapshot,reviews:Math.max(Number(required),changes+snapshot.requests+snapshot.pending),threads:unresolved}
}

// REST lists expose a total either in the response or in the parent check.
async function pages(api,path,field,total,validate){
  const result=[], ids=new Set()
  for(let page=1; ;page++){
    const data=await api(`${path}${path.includes('?')?'&':'?'}per_page=100&page=${page}`)
    validate?.(data)
    const rows=field?data[field]:data
    if(field){
      total??=data.total_count
      ensure(total===data.total_count)
    }
    ensure(count(total) && Array.isArray(rows) && rows.length<=100 && result.length+rows.length<=total)
    for(const row of rows){
      if(field){
        ensure(count(row.id) && row.id>0 && !ids.has(row.id))
        ids.add(row.id)
      }
      result.push(row)
    }
    if(result.length===total)return result
    ensure(rows.length===100)
  }
}

async function report(api,base,run){
  const path=`${base}/check-runs/${run.id}`
  const detail=await api(path)
  for(const key of ['id','name','head_sha','status','conclusion'])ensure(detail[key]===run[key])
  const output=detail.output
  ensure(detail.app?.slug===run.app.slug && detail.app?.id===run.app.id && count(output.annotations_count))
  ensure(!run.truncated && !detail.truncated && !output.truncated && !run.output?.truncated)
  const fields=['title','summary','text'].map(key=>output[key])
  ensure(fields.every(value=>value===null || typeof value==='string'))
  // A contradictory list response is also evidence of an unstable report.
  if(run.output)for(const key of ['title','summary','text','annotations_count']){
    if(key in run.output)ensure(run.output[key]===output[key])
  }
  const annotations=output.annotations_count
    ?await pages(api,path+'/annotations',null,output.annotations_count):[]
  for(const note of annotations){
    ensure(['notice','warning','failure'].includes(note.annotation_level) && label(note.message))
    const text=[note.title,note.message,note.raw_details]
    ensure(text.every(value=>value==null || typeof value==='string'))
  }
  return classify(run,output,annotations)
}

export async function review(input,options){
  const result={blocked:true,correctable:false,pending:false,waiting:false,failures:[],diagnostics:[],
    hints:[],reasons:[],head:'',checks:[],graphify:[],reviews:0,threads:0}
  const block=reason=>{ if(!result.reasons.includes(reason))result.reasons.push(reason) }
  let error='Repository, PR-Nummer oder GitHub-Zugang fehlt oder ist ungültig.'
  try {
    const {repo,number}=input, {allowed,token,request=fetch}=options
    ensure(typeof repo==='string' && repo===allowed && /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i.test(repo))
    ensure(!['.','..'].includes(repo.split('/')[1]) && count(number) && number>0 && number<=2147483647)
    ensure(label(token) && !/\s/.test(token))
    const project='requiredChecks' in options
    const required=Array.isArray(options.requiredChecks)?[...options.requiredChecks]:[]
    const configured=!project||(required.length>0&&new Set(required).size===required.length&&
      required.every(name=>label(name)&&name.trim()===name&&!/[\x00-\x1f\x7f]/.test(name)&&!graphify(name)))
    if(!configured)block('Die Liste der CI-Pflichtchecks fehlt oder ist ungültig.')
    const base='/repos/'+repo, signal=AbortSignal.timeout(25000)
    let calls=0
    async function api(path,body){
      ensure(++calls<=80)
      const response=await request('https://api.github.com'+path,{
        method:body?'POST':'GET',redirect:'error',signal,
        headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
          'content-type':'application/json','x-github-api-version':'2022-11-28'},
        body:body?JSON.stringify(body):undefined
      })
      ensure(response.ok && !response.redirected)
      return response.json()
    }
    error='PR und Reviews konnten nicht vollständig geprüft werden.'
    const start=await pull(api,repo,number)
    result.head=start.head
    result.reviews=start.reviews
    result.threads=start.threads
    const commit=`${base}/commits/${start.head}`
    error='GitHub-Checks sind unvollständig oder nicht abrufbar.'
    const runs=await pages(api,commit+'/check-runs?filter=latest','check_runs')
    const reports=[]
    for(const run of runs){
      ensure(run.head_sha===start.head && label(run.name) && label(run.app?.slug))
      const done=run.status==='completed', status=done?run.conclusion:run.status
      ensure(done||running.has(run.status))
      ensure(done?['success','cancelled','failure','neutral','skipped','stale','timed_out','action_required','startup_failure'].includes(status):run.conclusion===null)
      ensure(!run.name.includes(token))
      result.checks.push({name:run.name,status})
      if(status!=='success')block('Mindestens ein Check ist offen oder nicht erfolgreich.')
      if(graphify(run.name) || graphify(run.app.slug))reports.push(run)
    }
    error='Commit-Status ist unvollständig oder nicht abrufbar.'
    const contexts=new Set()
    let combined
    const statuses=await pages(api,commit+'/status','statuses',undefined,data=>{
      ensure(data.sha===start.head && ['success','failure','pending','error'].includes(data.state))
      combined??=data.state
      ensure(combined===data.state)
    })
    for(const {context,state} of statuses){
      ensure(label(context) && !context.includes(token) && !contexts.has(context.toLowerCase()))
      contexts.add(context.toLowerCase())
      ensure(['success','failure','pending','error'].includes(state))
      result.checks.push({name:context,status:state})
      if(state!=='success')block('Mindestens ein Commit-Status ist offen oder fehlgeschlagen.')
    }
    const stableStatus=combined===combinedState(statuses)
    if(!stableStatus)block('Kombinierter Commit-Status weicht von den Einzelmeldungen ab.')
    const graphStatus=statuses.some(s=>graphify(s.context))
    if(graphStatus)block('Ein Graphify-Commit-Status enthält keinen vollständigen Check-Bericht.')
    const names=new Set(result.checks.map(c=>c.name))
    const unique=!project||names.size===result.checks.length
    if(!unique)block('Ein Check-Name ist mehrfach vorhanden.')
    const missing=configured&&required.some(name=>!names.has(name))
    if(missing)block('Mindestens ein erwarteter CI-Pflichtcheck fehlt.')
    error='Graphify-Details oder Annotationen sind unvollständig oder nicht abrufbar.'
    if(reports.length!==1)block('Genau ein aktueller Graphify-Vollbericht ist erforderlich.')
    const evidence=[]
    for(const run of reports){
      const data=await report(api,base,run)
      evidence.push(data)
      result.graphify.push(data.message)
      if(data.kind!=='clean')block('Graphify meldet Befunde oder liefert keinen eindeutigen Vollbericht.')
    }
    // A new fix check can replace a full report without a new commit.
    error='Die neuesten Checks haben sich während der Prüfung geändert.'
    const latest=await pages(api,commit+'/check-runs?filter=latest','check_runs')
    const signature=items=>JSON.stringify(items.map(r=>[r.id,r.head_sha,r.name,r.app?.id,r.app?.slug,r.status,r.conclusion,
      r.truncated,r.output?.title,r.output?.summary,r.output?.text,r.output?.annotations_count,r.output?.truncated]).sort((a,b)=>a[0]-b[0]))
    ensure(signature(runs)===signature(latest))
    error='Der Commit-Status hat sich während der Prüfung geändert.'
    const finalStatuses=await pages(api,commit+'/status','statuses',undefined,data=>ensure(data.sha===start.head&&data.state===combined))
    const summary=rows=>JSON.stringify(rows.map(({id,context,state})=>[id,context,state]).sort((a,b)=>a[0]-b[0]))
    ensure(summary(statuses)===summary(finalStatuses))
    error='PR-Kopf und Reviews konnten nicht erneut geprüft werden.'
    const end=await pull(api,repo,number)
    result.reviews=end.reviews
    result.threads=end.threads
    if(end.head!==start.head)block('Der PR-Kopf hat sich geändert. Erneut prüfen.')
    else if(Object.keys(start).some(key=>start[key]!==end[key]))block('Der PR- oder Review-Stand hat sich geändert. Erneut prüfen.')
    if(end.state!=='OPEN' || end.isDraft)block('Der PR ist geschlossen oder ein Entwurf.')
    if(end.reviews)block('Reviews oder Änderungsanfragen sind offen.')
    if(end.threads)block('Review-Diskussionen sind ungelöst.')
    result.complete=end.head===start.head&&Object.keys(start).every(key=>start[key]===end[key])
    result.open=end.state==='OPEN'&&!end.isDraft
    const graph=evidence.length===1?evidence[0]:null
    const resolved=graph?.kind==='clean'||graph?.kind==='finding'
    const interim=graph?.message==='Graphify-Vollbericht steht noch aus'
    const active=reports.length===1&&running.has(reports[0].status)&&reports[0].name==='Graphify'&&
      reports[0].app.slug==='graphify-labs'&&reports[0].app.id===4356270
    const consistent=result.complete&&result.open&&!result.reviews&&!result.threads&&stableStatus&&
      configured&&unique&&!graphStatus&&(resolved||interim||active||reports.length===0)&&
      result.checks.every(c=>c.status==='success'||c.status==='failure'||running.has(c.status))
    result.waiting=consistent&&(missing||reports.length===0)
    result.pending=consistent&&(interim||result.checks.some(c=>running.has(c.status)))
    const failures=result.checks.filter(c=>c.status==='failure').map(c=>c.name)
    result.correctable=consistent&&resolved&&!result.waiting&&!result.pending&&(graph.kind==='finding'||failures.length>0)
    if(result.correctable){
      // Only stable digests and local categories leave the display data path.
      result.failures=failures.map(name=>createHash('sha256').update(name).digest('hex')).sort()
      result.diagnostics=[...new Set(failures.map(diagnostic))].sort()
      result.hints=graph.hints??[]
    }
    result.blocked=result.reasons.length>0
  } catch {
    block(error)
  }
  return result
}
