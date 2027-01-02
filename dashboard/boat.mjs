import fs from 'node:fs'
import {randomUUID} from 'node:crypto'

const active = new Set(['ready','idle','running'])
const check = (condition,message) => { if(!condition) throw new BoatError(message) }
export class BoatError extends Error {name='BoatError'}

// Serialize mutations across tabs. A dedicated label scopes the list to this installation.
export function boatService(root,request=fetch){
  // Only the internal scheduler can create managed overflow leases.
  const file=root+'/boat.json'
  let cfg=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{
    scope:randomUUID(),max:2,minutes:30,budget:10,environment:'',key:''
  }
  function save(next){
    fs.writeFileSync(file+'.tmp',JSON.stringify(next),{mode:0o600})
    fs.renameSync(file+'.tmp',file)
    cfg=next
  }
  async function api(path,body,token=cfg.key,nonce){
    const res=await request('https://boat.dev/api/v1/sandboxes'+path,{
      method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(16000),
      headers:{authorization:'Bearer '+token,'content-type':'application/json',
        ...(nonce?{'Idempotency-Key':nonce}:{})},
      body:body?JSON.stringify(body):undefined
    })
    const data=await res.json()
    const code=data.error?.code||data.code
    check(res.ok&&data.ok!==false,'Boat HTTP '+res.status+(typeof code==='string'&&/^[a-z_]{2,64}$/.test(code)?' · '+code:''))
    return data
  }
  async function list(token){
    const data=await api('?limit=200&include=cost&label=happy_stack%3D'+cfg.scope,undefined,token)
    check(Array.isArray(data.sandboxes),'Ungültige Boat-Antwort')
    const boxes=data.sandboxes.filter(s=>s.labels?.happy_stack===cfg.scope).map(s=>({
      job:cfg.pending?.[s.id]?"Wartet auf VM":cfg.results?.[s.id],requestId:s.labels.happy_request,id:s.id,name:s.name,state:s.state,type:s.type,until:s.archiveAfter,
      snapshot:s.snapshotAvailable,usd:s.cost?.dollars,seconds:s.cost?.seconds
    }))
    return {boxes,partial:!!data.pageInfo?.hasMore}
  }
  async function provision(b,path=''){
    const opts={type:b.size,ttlSeconds:cfg.minutes*60,labels:{happy_stack:cfg.scope,happy_request:b.nonce},requireDiskRetention:true}
    if(!path){
      opts.visibility='private'
      if(cfg.environment)opts.environment=cfg.environment
      else opts.noEnv=true
    }
    const d=await api(path,opts,cfg.key,b.nonce)
    const id=d.sandbox?.id||d.id
    check(/^bx_[a-z0-9]{8}$/.test(id),'Antwort prüfen · VM wurde möglicherweise gestartet')
    return id
  }
  function record(job,id,queue){
    const leases={...cfg.leases}
    if(job.overflow)leases[id]={nonce:job.nonce,project:job.project,until:Date.now()+cfg.minutes*60000}
    const pending={...cfg.pending}
    if(job.text)pending[id]={text:job.text,until:Date.now()+240000}
    save({...cfg,leases,queue,pending,notice:'Auftrag '+job.nonce.slice(0,8)+' auf '+id})
  }
  let busy=false
  // Mark a job before sending. A lost HTTP reply must not cause a second paid prompt.
  async function tick(){
    if(busy||!cfg.key||(!Object.keys(cfg.pending||{}).length&&!cfg.queue?.length&&!Object.keys(cfg.leases||{}).length))return
    busy=true
    try{
      const {boxes,partial}=await list()
      // Never stop an unrelated VM, including after id reuse or a partial listing.
      for(const [id,lease] of Object.entries(cfg.leases||{})){
        const vm=boxes.find(s=>s.id===id&&s.requestId===lease.nonce)
        if(partial||!/^bx_[a-z0-9]{8}$/.test(id))continue
        if(!vm){
          // Allow for eventual consistency. Never act on an absent or reused ID.
          if(!Number.isFinite(lease.until)||Date.now()<lease.until)continue
          const leases={...cfg.leases},pending={...cfg.pending}
          delete leases[id];delete pending[id]
          save({...cfg,leases,pending,notice:'Reservierung abgelaufen · VM nicht bestätigt, Anbieter prüfen'})
          return
        }
        const over=boxes.every(s=>Number.isFinite(s.usd)&&s.usd>=0)&&boxes.reduce((n,s)=>n+s.usd,0)>=cfg.budget
        const revoked=lease.project!==process.env.JOB_PROJECT||lease.project!==process.env.OVERFLOW_PROJECT
        if(vm.state!=='archived'&&Date.now()<lease.until&&!over&&!revoked)continue
        if(vm.state!=='archived')await api('/'+id+'/stop',{requireDiskRetention:true})
        const leases={...cfg.leases},pending={...cfg.pending}
        delete leases[id];delete pending[id]
        save({...cfg,leases,pending,notice:'Cloud-Laufzeit beendet. Archiv prüfen.'})
        return
      }
      const queue=cfg.queue||[]
      if(queue.length){
        const [job,...rest]=queue
        const recovered=boxes.find(vm=>vm.requestId===job.nonce)
        if(recovered){
          record(job,recovered.id,rest)
          return
        }
        if(job.overflow&&(job.project!==process.env.OVERFLOW_PROJECT||job.project!==process.env.JOB_PROJECT)){
          save({...cfg,queue:rest,notice:'Cloud-Freigabe entzogen'})
          return
        }
        const complete=!partial&&boxes.every(s=>Number.isFinite(s.usd)&&s.usd>=0)
        if(Date.now()>job.until){
          save({...cfg,queue:rest,notice:'Wartezeit abgelaufen · '+job.nonce.slice(0,8)})
        }else if(complete&&boxes.reduce((sum,s)=>sum+s.usd,0)<cfg.budget&&
          boxes.filter(s=>s.state!=='archived').length<cfg.max&&!Object.keys(cfg.pending||{}).length){
          // Reuse the original idempotency key after network failures.
          let id
          try{id=await provision(job,job.path)}
          catch(e){
            save({...cfg,notice:'VM-Start prüfen · '+job.nonce.slice(0,8)+' · '+(e instanceof BoatError?e.message:'Antwort ausstehend')})
            throw e
          }
          record(job,id,rest)
          return
        }
      }
      for(const [id,job] of Object.entries(cfg.pending||{})){
        const vm=boxes.find(s=>s.id===id)
        if(!vm&&Date.now()<job.until)continue
        if(vm&&!active.has(vm.state)&&Date.now()<job.until&&!['error','archived','cancelled'].includes(vm.state))continue
        const pending={...cfg.pending},results={...cfg.results}
        delete pending[id]
        const lease=cfg.leases?.[id]
        const eligible=vm&&(!lease||vm.requestId===lease.nonce&&lease.project===process.env.JOB_PROJECT&&lease.project===process.env.OVERFLOW_PROJECT)&&active.has(vm.state)&&Date.now()<job.until&&!partial&&
          boxes.every(s=>Number.isFinite(s.usd)&&s.usd>=0)&&boxes.reduce((n,s)=>n+s.usd,0)<cfg.budget
        results[id]=eligible?'Versand unbestätigt · Verlauf prüfen':'Nicht gesendet · Zeit, Status oder Limit prüfen'
        save({...cfg,pending,results})
        if(eligible){
          const response=await api('/'+id+'/prompt',{provider:'codex',prompt:job.text})
          save({...cfg,results:{...results,[id]:'Gesendet · '+response.promptId}})
        }
        break
      }
    }finally{busy=false}
  }
  function overflow(job){
    check(!busy&&cfg.key&&cfg.environment&&job.repo&&job.repo===process.env.OVERFLOW_PROJECT&&
      job.repo===process.env.JOB_PROJECT&&job.cloud===true,'Cloud nicht freigegeben')
    check(typeof job.text==='string'&&job.text.length<=11500&&/^[a-f0-9-]{36}$/.test(job.id),'Auftrag prüfen')
    if(cfg.managed?.includes(job.id))return
    check(!cfg.queue?.length&&!Object.keys(cfg.pending||{}).length&&!Object.keys(cfg.leases||{}).length,'Cloud ausgelastet')
    const text=`Nur in der freigegebenen Boat-Umgebung für ${job.repo} mit Basis ${job.base} arbeiten. Vor Änderungen Basis prüfen. Tests ausführen, Patch zur manuellen Übernahme bereitstellen, nichts pushen.\n${job.text}`
    const task={nonce:job.id,project:job.repo,overflow:true,size:'small',text,until:Date.now()+240000}
    save({...cfg,queue:[task],managed:[...(cfg.managed||[]).slice(-199),job.id]})
  }
  const run=async b=>{

    const op=b.op
    if(op==='disconnect'||op==='settings')check(!Object.keys(cfg.leases||{}).length,'Verwaltete VM zuerst stoppen')
    if(op==='disconnect'){
      check(!busy,'Aktion läuft')
      save({...cfg,key:'',pending:{},results:{},queue:[],notice:''})
      return {ok:true}
    }
    check(!busy,'Boat-Anfrage läuft bereits')
    busy=true
    try{
      if(op==='settings'){
        const key=b.key||cfg.key
        check(typeof key==='string'&&/^[!-~]{10,512}$/.test(key),'Boat-API-Schlüssel prüfen')
        check(Number.isInteger(b.minutes)&&b.minutes>=5&&b.minutes<=120&&
          Number.isInteger(b.max)&&b.max>=1&&b.max<=10&&Number.isFinite(b.budget)&&b.budget>0&&
          typeof b.environment==='string'&&/^[a-zA-Z0-9_-]{0,64}$/.test(b.environment),'Einstellungen prüfen')
        check(!Object.keys(cfg.pending||{}).length&&!cfg.queue?.length,'Startauftrag noch offen')
        await list(key)
        save({...cfg,key,minutes:b.minutes,max:b.max,budget:b.budget,environment:b.environment})
        return {ok:true}
      }
      const {max,minutes,budget,environment}=cfg
      const settings={max,minutes,budget,environment,connected:!!cfg.key}
      if(op==='list'&&!cfg.key)return {...settings,boxes:[]}
      check(cfg.key,'Boat zuerst verbinden')
      if(op==='cancel'){
        save({...cfg,queue:(cfg.queue||[]).filter(j=>j.nonce!==b.nonce)})
        return {ok:true}
      }
      const {boxes,partial}=await list()
      const total=boxes.reduce((n,s)=>n+(s.usd||0),0)
      if(op==='list')return {...settings,boxes,total,partial,notice:cfg.notice,queue:(cfg.queue||[]).map(({nonce,until,size})=>({nonce,until,size}))}
      const vm=boxes.find(s=>s.id===b.id)
      if(op!=='create'&&op!=='queue')check(vm&&/^bx_[a-z0-9]{8}$/.test(b.id),'Unbekannte VM')
      const path='/'+b.id
      if(['create','fork','resume','prompt','queue'].includes(op)){
        check(b.confirm===true,'Kostenpflichtige Aktion bestätigen')
        check(!partial&&boxes.every(s=>Number.isFinite(s.usd)&&s.usd>=0)&&total<budget,'Kosten unvollständig oder Monatsgrenze erreicht')
        if(op!=='prompt'&&op!=='queue')check(boxes.filter(s=>s.state!=='archived').length<max,'VM-Limit erreicht')
      }
      if(['create','fork','queue'].includes(op)){
        check(['small','default'].includes(b.size)&&/^[0-9a-f-]{36}$/.test(b.nonce),'Größe oder Vorgangs-ID ungültig')
        check(!b.text||(op!=='fork'&&typeof b.text==='string'&&b.text.length<=12000&&cfg.environment),'Für den Startauftrag eine Boat-Umgebung mit Codex-Zugang auswählen')
        if(op==='queue'){
          const queue=cfg.queue||[]
          check(typeof b.text==='string'&&b.text.trim()&&queue.length<10&&!queue.some(j=>j.nonce===b.nonce),'Auftrag fehlt, doppelt oder Warteschlange voll')
          save({...cfg,queue:[...queue,{size:b.size,text:b.text,nonce:b.nonce,until:Date.now()+3600000}]})
          return {ok:true}
        }
        const queue=cfg.queue||[]
        check(!queue.some(j=>j.immediate),'Start läuft noch. Bitte aktualisieren.')
        const job={immediate:true,nonce:b.nonce,text:b.text,size:b.size,
          path:op==='create'?'':path+'/fork',until:Date.now()+240000}
        save({...cfg,queue:[job,...queue]})
        try{
          const id=await provision(job,job.path)
          record(job,id,queue)
          return {id}
        }catch(e){
          if(e instanceof BoatError&&/^Boat HTTP 4/.test(e.message)&&!e.message.includes('409')){
            save({...cfg,queue})
            throw e
          }
          throw new BoatError('Start unbestätigt. Automatischer Abgleich läuft. Bitte aktualisieren.')
        }
      }
      if(op==='resume'){
        check(vm.state==='archived','VM ist nicht archiviert')
        await api(path+'/resume',{ttlSeconds:minutes*60})
      }else if(op==='stop'){
        if(cfg.pending?.[b.id]){
          const pending={...cfg.pending}
          delete pending[b.id]
          save({...cfg,pending})
        }
        await api(path+'/stop',{requireDiskRetention:true})
      }else if(op==='events'){
        const d=await api(path+'/events?limit=40&sort=desc')
        return {items:d.events.map(e=>({type:e.type,text:typeof e.data?.content==='string'?e.data.content.slice(0,6000):''})).reverse()}
      }else{
        check(active.has(vm.state),'VM ist noch nicht bereit')
        if(op==='prompt'){
          check(typeof b.text==='string'&&b.text.trim()&&b.text.length<=12000,'Auftrag prüfen')
          const d=await api(path+'/prompt',{provider:'codex',prompt:b.text})
          return {id:d.promptId}
        }else if(op==='interrupt'){
          await api(path+'/interrupt',{})
        }else if(op==='desktop'){
          const d=await api(path+'/desktop?vnc=1',{publicAccess:false})
          check(!d.provisioning&&d.desktopUrl,'Desktop startet. Bitte erneut öffnen.')
          const url=new URL(d.desktopUrl)
          check(url.protocol==='https:'&&!url.username&&!url.password,'Desktop-URL ungültig')
          return {url:url.href}
        }else throw new BoatError('Unbekannte Aktion')
      }
      return {ok:true}
    }finally{busy=false}
  }
  return Object.assign(run,{tick,overflow})
}
