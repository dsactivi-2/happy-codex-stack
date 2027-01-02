import {diagnosis,sensitive} from './safety.mjs'
import fs from 'node:fs'
import http from 'node:http'
import {createHash} from 'node:crypto'
import {pressure} from './health.mjs'

const check=(ok,reason)=>{if(!ok)throw new QueueError(reason)}
export class QueueError extends Error{}
const hash=data=>createHash('sha256').update(data).digest('hex')
const validId=id=>typeof id==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
const open=j=>['waiting','running','dispatching'].includes(j.state)
export function worker(job,signal,socketPath='/jobs/jobs.sock',pack){
  return new Promise((resolve,reject)=>{
    const req=http.request({method:job?'POST':'GET',socketPath,path:job?'/run':'/ready',agent:false,signal},res=>{
      let raw=''
      res.setEncoding('utf8').on('data',s=>{raw+=s;if(raw.length>1800000)req.destroy(Error())})
      res.on('error',reject).on('end',()=>{
        try{if(res.statusCode!==200)throw Error();resolve(JSON.parse(raw))}catch{reject(Error('worker'))}
      })
    })
    req.on('error',reject)
    if(pack){req.write(JSON.stringify(job)+'\n');req.end(pack)}
    else req.end(job?JSON.stringify(job):undefined)
  })
}
export function scheduler({root,allowed,sample,run=worker,overflow,now=Date.now,authorize,keys=[],protect=false}){
  const file=root+'/operations.json'
  let jobs=[],damaged=false
  try{
    if(fs.existsSync(file)){
      const list=JSON.parse(fs.readFileSync(file,'utf8'))
      if(!Array.isArray(list)||list.some(j=>!validId(j?.id)||typeof j.repo!=='string'||!Number.isSafeInteger(j.issue)||
        !['waiting','running','dispatching','tested','red','failed','cancelled','expired','uncertain','revoked','cloud'].includes(j.state)))throw Error()
      jobs=list
    }
  }catch{damaged=true}
  const save=()=>{
    check(!damaged,'Warteschlange prüfen')
    fs.writeFileSync(file+'.tmp',JSON.stringify(jobs),{mode:0o600,flush:true})
    fs.renameSync(file+'.tmp',file)
  }
  let active,busy=false,lastTick=null,reason='unknown'
  function finish(job,state){job.state=state;job.finished=now();delete job.text;save()}
  // Never replay a possibly delivered command after losing its acknowledgement.
  if(!protect)for(const j of jobs)if(j.repo===allowed&&['running','dispatching'].includes(j.state))finish(j,'uncertain')
  function enqueue({id,repo,issue,base,text,cloud=false,parent=null,cycle=null}){
    check(validId(id)&&repo===allowed&&!!allowed&&Number.isSafeInteger(issue)&&issue>0&&
      typeof base==='string'&&/^[a-f0-9]{40}$/.test(base)&&typeof text==='string'&&text.trim()&&text.length<=24000,'Auftrag prüfen')
    check(!sensitive(text,keys),'Vertrauliche Angaben im Auftrag prüfen')
    check(cloud===false||cloud===true&&!!overflow,'Cloud nicht freigegeben')
    const signature=hash(JSON.stringify([repo,issue,base,text,cloud,parent,cycle]))
    const found=jobs.find(j=>j.id===id)
    if(found){check(found.signature===signature,'Vorgangs-ID bereits belegt');return {id}}
    check(jobs.filter(open).length<10,'Warteschlange voll')
    check(!jobs.some(j=>open(j)&&j.repo===repo&&j.issue===issue),'Issue bereits eingeplant')
    const prev=parent&&jobs.find(j=>j.id===parent)
    if(parent){
      const valid=cycle?prev?.cycle===cycle&&!cloud&&(prev.state==='tested'||prev.state==='red'&&prev.base===base):
        !prev?.cycle&&prev?.state==='tested'&&prev.attempt<2
      check(valid&&prev.repo===repo&&prev.issue===issue&&!jobs.some(j=>j.parent===parent),'Korrekturlimit erreicht')
    }
    check(jobs.length<200,'Archiv voll. Ergebnisse sichern und abgeschlossene Vorgänge bereinigen.')
    jobs.push({id,signature,repo,issue,base,text,cloud,parent,cycle,attempt:prev?prev.attempt+1:0,created:now(),state:'waiting'})
    save();return {id}
  }
  function cancel(id){
    const j=jobs.find(j=>j.id===id&&j.repo===allowed)
    check(j&&['waiting','running'].includes(j.state),'Kein abbrechbarer Auftrag')
    if(j.state==='running')active.abort()
    else finish(j,'cancelled')
  }
  async function tick(){
    let running
    if(busy)return
    busy=true
    try{
      lastTick=now()
      for(const j of jobs)if(j.state==='waiting'&&now()-j.created>3600000)finish(j,'expired')
      const job=jobs.find(j=>j.state==='waiting')
      if(!job){reason='idle';return}
      if(job.repo!==allowed){reason='paused';return}
      if(sensitive(job.text,keys))return finish(job,'revoked')
      reason=pressure(sample(),now())
      if(reason!=='ready'){
        if(!overflow||!job.cloud||!['cpu','ram'].includes(reason)||now()-job.created<60000)return
        job.state='dispatching';save()
        try{await overflow(job);finish(job,'cloud')}
        catch(e){if(e.name==='BoatError'){job.state='waiting';reason='cloud-limit';save()}else finish(job,'uncertain')}
        return
      }
      if(active){reason='busy';return}
      const w=await run(null,AbortSignal.timeout(3000)).catch(()=>null)
      if(job.state!=='waiting')return
      if(!w?.ready||w.project!==allowed){reason='worker';return}
      if(job.cycle){
        const permitted=authorize?await authorize(job):false
        if(permitted===null){reason='paused';return}
        if(!permitted){if(job.state==='waiting')finish(job,'revoked');return}
      }
      if(job.state!=='waiting')return
      reason=pressure(sample(),now());if(reason!=='ready')return
      active=new AbortController();job.state='running';job.started=now();save()
      running=perform(job)
    }finally{busy=false}
    return running
  }
  async function perform(job){
      try{
        const signal=AbortSignal.any([active.signal,AbortSignal.timeout(1250000)])
        const input={repo:job.repo,issue:job.issue,base:job.base,text:job.text}
        if(job.cycle){
          input.cycle=true
          const prev=job.parent&&jobs.find(j=>j.id===job.parent)
          if(job.parent&&(!prev||prev.cycle!==job.cycle||prev.issue!==job.issue||prev.repo!==job.repo||!['red','tested'].includes(prev.state)))throw Error()
          if(prev?.state==='red'){
            if(prev.base!==job.base||prev.digest!==hash(prev.patch)||sensitive(prev.patch,keys))throw Error()
            input.previous=prev.patch
          }
        }
        const r=await run(input,signal)
        if(active.signal.aborted)return finish(job,'cancelled')
        if(!r||r.base!==job.base||typeof r.patch!=='string'||!r.patch.trim()||Buffer.byteLength(r.patch)>262144||sensitive(r.patch,keys))throw Error()
        const diagnostic=job.cycle&&r.tested===false&&diagnosis(r.diagnostic)
        if(r.tested!==true&&(!diagnostic||sensitive(JSON.stringify(diagnostic),keys)))throw Error()
        if(diagnostic)job.diagnostic=diagnostic
        job.patch=r.patch;job.digest=hash(r.patch);finish(job,diagnostic?'red':'tested')
      }catch{finish(job,active.signal.aborted?'cancelled':'failed')}
      finally{active=null}
  }
  function result(id){
    const job=jobs.find(j=>j.id===id&&j.repo===allowed&&j.state==='tested')
    check(job&&job.digest===hash(job.patch)&&!sensitive(job.patch,keys),'Kein geprüftes Ergebnis')
    return {repo:job.repo,issue:job.issue,base:job.base,patch:job.patch,digest:job.digest}
  }
  function list(){return {reason,lastTick,jobs:jobs.filter(j=>j.repo===allowed).map(({id,issue,base,state,attempt,created,finished,cycle})=>({id,issue,base,state,attempt,created,finished,cycle}))}}
  function prune(){
    const keep=new Set(jobs.filter(j=>j.repo!==allowed||!j.finished||now()-j.finished<7*86400000).map(j=>j.id))
    for(let i=jobs.length-1;i>=0;i--)if(keep.has(jobs[i].id))keep.add(jobs[i].parent);else jobs.splice(i,1)
    save()
  }
  function failure(id,cycle){
    const job=jobs.find(j=>j.id===id&&j.cycle===cycle&&j.repo===allowed&&j.state==='red')
    check(job&&job.digest===hash(job.patch)&&diagnosis(job.diagnostic),'Fehlerstand prüfen')
    return {diagnostic:diagnosis(job.diagnostic),digest:job.digest}
  }
  return {enqueue,tick,cancel,list,result,prune,failure,damaged}
}
