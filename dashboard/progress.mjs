import {createHash} from 'node:crypto'
import fs from 'node:fs'

export const budget={calls:24,perIssue:8,window:4*3600000,checks:30*60000}
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
const stages=new Set(['queued','patch','publishing','review','manual','attention','obsolete','uncertain','failed','expired','cancelled','revoked','limit','hold','red','cloud'])
export function readJournal(file){
  try{
    if(!fs.lstatSync(file).isFile())throw Error()
    const state=JSON.parse(fs.readFileSync(file,'utf8'))
    if(!record(state)||!uuid(state.id)||!record(state.items)||!record(state.skipped)||
      typeof state.repo!=='string'||!Number.isSafeInteger(state.repoId)||state.repoId<=0||
      !Number.isFinite(state.started)||typeof state.branch!=='string'||!state.branch||
      !['active','stopped','paused'].includes(state.status)||typeof state.publish!=='boolean')throw Error()
    for(const [number,item] of Object.entries(state.items)){
      if(!record(item)||!Number.isSafeInteger(item.number)||item.number<=0||String(item.number)!==number||
        !stages.has(item.stage)||!Number.isSafeInteger(item.attempt)||item.attempt<0||
        typeof item.branch!=='string'||!item.branch.startsWith(`happy/issues/${number}-`)||
        !uuid(item.branch.slice(`happy/issues/${number}-`.length))||
        (item.pr!==undefined&&(!Number.isSafeInteger(item.pr)||item.pr<=0))||
        (item.seen!==undefined&&(!Array.isArray(item.seen)||item.seen.some(x=>!/^([a-f0-9]{64})$/.test(x))))||
        (item.stage!=='attention'&&(!uuid(item.job)||!(/^[a-f0-9]{40}$/).test(item.base)||!(/^[a-f0-9]{64}$/).test(item.fingerprint))))throw Error()
    }
    return {state}
  }catch(e){return e.code==='ENOENT'?{state:null}:{state:null,damaged:true}}
}

export function triage(issues,items){
  let rank=0
  return issues.map(({number,priority,reason,dependencies=[],manualUnlock=false})=>{
    const item=items[number],taken=item&&item.stage!=='obsolete'
    const group=manualUnlock?'manual':reason&&!(item?.pr&&reason==='Offener PR')?
      (reason==='Vorgänger offen'?'waiting':'blocked'):taken?'tracked':'ready'
    return {number,priority,reason,dependencies,manualUnlock,group,rank:group==='ready'?++rank:null}
  })
}

const kinds={assertion:'Assertion',syntax:'Syntax',types:'Typprüfung',module:'Modulauflösung',tests:'Tests',test:'Tests',build:'Build',lint:'Lint',other:'CI'}
export function localFinding({diagnostic:d,digest:patch}){
  const location=d.path?` in ${d.path}:${d.line}`:''
  const detail=`Lokal · ${kinds[d.category]}${location} · ${d.failed} fehlgeschlagen`
  // A different patch or a timestamp alone is never evidence of progress.
  return {detail,stamp:digest(['local',d]),local:d,patch,advice:`${detail}. Vorhandenen Patch korrigieren und Tests erneut ausführen.`}
}
export function remoteFinding(r){
  const hints=r.hints.map(h=>`Graphify ${h.category} in ${h.path}:${h.line}`).sort()
  const categories=r.diagnostics.map(k=>kinds[k]||'CI')
  const detail=[...categories,...hints].join(' · ')
  return {detail,stamp:digest(['remote',r.failures,hints]),remote:[...r.failures,...hints.map(digest)],advice:`${detail}. Fehler reproduzieren, Ursache beheben und erneut testen.`}
}
