import {source} from './publish.mjs'

const unknown={kind:'unknown',message:'Graphify-Vollbericht fehlt, ist veraltet oder widersprüchlich'}
const clean={kind:'clean',message:'Keine Befunde gemeldet'}
const lines=value=>value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean)
const location=/`([^`\s:]{1,200}):([1-9]\d{0,6})`/g
const header='**Graphify reviewed this change.**'
const notice='**This PR changes instructions that AI tools follow.** It changes `AGENTS.md`. AI code review and coding tools read this file and follow what it says, so this change affects how those tools behave. Please review it carefully.'
const staticTail='no coupling regressions or blocking issues in the code graph. That is not the same as safe to merge: see what was not checked.'
const gate="**Static checks:** no blocking issues in the code graph (no health regressions, tests not run — proofs not run this pass). They do not cover the code review's findings."
const reviewLine='**Code review:** the investigation completed'

// Parse known sections, not sentiment. Accept only the advisory forms we have
// observed. New templates remain blocked for review instead of creating jobs.
function details(text,head){
  const rows=lines(text)
  if(rows.shift()!==header||rows.shift()!=='---')return null
  const verdict=rows.shift()
  const n=verdict===reviewLine+' and reported no issues.'?0:
    Number(/^\*\*Code review:\*\* the investigation completed\. ([1-9]\d?) issues? found\.(?: They are on this review's page in Graphify, and in the Graphify code review comment on this PR once it posts\.)?$/.exec(verdict)?.[1])
  if(!Number.isInteger(n))return null
  for(const expected of ['<details>','<summary>Analysis details — checks, impact, health</summary>',
    '### Gate & verification','## graphify gate',gate])if(rows.shift()!==expected)return null
  if(rows[0]==='### Docs that may be stale (advisory)'){
    rows.shift()
    if(!rows[0]?.startsWith('- ['))return null
    while(rows[0]?.startsWith('- [')){
      const row=rows.shift()
      if(!/^- \[`[^`]+` .+\]\(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[a-f0-9]{40}\/[^\s]+\): references changed symbols `[^`]+`$/.test(row)||!row.includes('/blob/'+head+'/'))return null
    }
  }
  if(rows.shift()!=='### Coupling & health (estimate)'||rows.shift()!=='## Graphify review')return null
  if(!/^\*\*Impact\*\* — \d+ functions? depend[s]? on the \d+ functions? this change touches\.$/.test(rows.shift()))return null
  const health=rows.shift()
  if(health==='**Health** — this change adds coupling hotspots:'){
    if(!rows[0]?.startsWith('- new:'))return null
    while(rows[0]?.startsWith('- new:'))if(!/^- new: `[^`]+` — \d+ callers?, \d+ callees?$/.test(rows.shift()))return null
  }else if(!/^\*\*Health\*\* — grade [A-F]; no new coupling hotspots\.$/.test(health))return null
  if(!/^\*\*Verification\*\* — \d+ functions? in the blast radius were not formally verified this run \(proofs are advisory here\)\.$/.test(rows.shift())||rows.shift()!=='</details>')return null
  if(!rows.length)return n
  if(rows.shift()!=='<!-- graphify-fv:start -->'||rows.shift()!=='## Formal verification')return null
  const basis=/^Compared merge-base `[a-f0-9]{40}` \(where this PR branched from the base branch\) against head `([a-f0-9]{40})`\. Changes on the base branch since then are not attributed to this PR\.$/.exec(rows.shift())
  if(basis?.[1]!==head)return null
  for(const expected of ['**PR-changed functions: none were verified**',
    '| equivalent (proved) | distinguished | may-equivalent (sampled) | unsupported | error |',
    '|---|---|---|---|---|','| 0 | 0 | 0 | 0 | 0 |','_No divergences or abstentions to report._'])if(rows.shift()!==expected)return null
  if(!/^_Formal verification is advisory: `equivalent` is a proof over a bounded sound subset; `may_equivalent` is sampled, not proven; `unsupported` and `error` are honest abstentions\. A vacuous check \(it never exercised the function\) is counted as not verified\. Only functions this PR changed are counted; context functions are listed separately\._$/.test(rows.shift()))return null
  return rows.length===1&&rows[0]==='<!-- graphify-fv:end -->'?n:null
}

export function classify(run,output,annotations){
  const {title,summary,text}=output
  if(run.app.slug!=='graphify-labs'||run.app.id!==4356270||run.name!=='Graphify'||
    run.status!=='completed'||run.conclusion!=='success'||![title,summary,text].every(v=>typeof v==='string'&&v.trim()))return unknown
  if(annotations.length)return {kind:'unknown',message:'Graphify-Annotationen manuell prüfen'}
  if(/full review queued|fix check|^New commits:/i.test(title))return {kind:'unknown',message:'Graphify-Vollbericht steht noch aus'}
  const confidence=/^([1-5])\/5 · (Looks safe to merge|Review before merging) · (High|Medium|Low) impact$/.exec(title)
  if(!confidence)return unknown
  const [,score,decision,impact]=confidence
  if((score==='5')!==(decision==='Looks safe to merge'))return unknown
  const rows=lines(summary)
  const advisory=rows.at(-1)==='<!-- graphify-fv:end -->'
  if(advisory){
    rows.pop()
    if(rows.pop()!=='**Formal verification** · No PR-changed functions were verified'||rows.pop()!=='<!-- graphify-fv:start -->')return unknown
  }
  if(advisory!==text.includes('<!-- graphify-fv:start -->'))return unknown
  // Only an inert trailing metadata comment may be discarded. Embedded or
  // unmatched markup cannot hide a second verdict or supply a positive signal.
  if(/^<!-- agent_instructions: [^<>]* -->$/.test(rows.at(-1)))rows.pop()
  if(rows.some(row=>/<!--|-->|full review queued|fix check|truncated|…/i.test(row)))return unknown
  const history=/^\*\*Since the last review:\*\* (\d{1,6}) of (\d{1,6}) fixed, (\d{1,6}) open$/.exec(rows[0])
  if(history)rows.shift()
  if(rows[0]===notice)rows.shift()
  if(rows.shift()!==`**Merge confidence: ${score}/5 · ${decision}** · ${impact} impact`)return unknown
  const finding=rows.shift(),match=/^([1-9]\d?) (P[012]) bugs?(?: checked against the code)?$/.exec(finding)
  const count=finding==='No issues reported'?0:Number(match?.[1])
  if(!Number.isInteger(count)||(count===0)!==(score==='5'))return unknown
  if(rows.pop()!=='**Not checked:** tests were not run; no formal proof of the changed code.')return unknown
  if(!['**No issues found by static checks** — '+staticTail,'**Static checks:** '+staticTail].includes(rows.pop()))return unknown
  const stamp=/^(?:(\d{1,6}) of (\d{1,6}) earlier findings resolved · )?Review [1-9]\d* · last reviewed `([a-f0-9]{7,40})`$/.exec(rows.pop())
  if(!stamp||!run.head_sha.startsWith(stamp[3]))return unknown
  if(history&&(+history[1]+ +history[3]!==+history[2]||+history[3]!==count))return unknown
  if(stamp[1]&&(+stamp[1]>+stamp[2]||(!count&&stamp[1]!==stamp[2])))return unknown
  const n=details(text,run.head_sha)
  if(!count)return n!==0||rows.length?unknown:clean
  const category=match[2],label=`${count} ${category}-${count===1?'Befund':'Befunde'}`
  const manual={kind:'unknown',message:`${label} · manuelle Prüfung`}
  if(n!==count)return {kind:'unknown',message:`${label} gemeldet · Detailbericht fehlt oder widerspricht`}
  if(history&&stamp[1]&&(history[1]!==stamp[1]||history[2]!==stamp[2]))return manual
  if(rows.length!==count||count>5)return manual
  const hints=[]
  for(const row of rows){
    if(/\b(?:no|none|not|zero|0 (?:bugs?|issues?|findings?)|resolved|fixed|open|review|P[0-3]|blocking|critical|merge confidence|queued|passed|dismissed|false positive)\b/i.test(row))return manual
    const marks=[...row.matchAll(location)]
    if(marks.length!==1||!source(marks[0][1]))return manual
    if(/[`<>]|\S+:\d+|[\u0000-\u001f]/.test(row.replace(marks[0][0],'')))return manual
    const [,path,line]=marks[0]
    if(hints.some(h=>h.path===path&&h.line===Number(line)))return manual
    hints.push({path,line:Number(line),category})
  }
  return {kind:'finding',message:`${label} mit Fundstelle`,hints}
}
