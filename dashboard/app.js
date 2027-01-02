const $=s=>document.querySelector(s)
const names={hub:'Zentrale',codex1:'Codex 1',codex2:'Codex 2',codex3:'Codex 3'}
let key='',node='hub',state={},selected='',workspace='',errorTimer,reading=false
const el=(tag,text,cls='')=>Object.assign(document.createElement(tag),{textContent:text,className:cls})
function button(text,click,cls=''){
  const b=el('button',text,cls)
  b.onclick=click
  return b
}
function report(e){
  const box=$('dialog').open?$('#modalError'):$('#toast')
  box.textContent=e.message
  box.hidden=false
  clearTimeout(errorTimer)
  errorTimer=setTimeout(()=>{box.hidden=true},6500)
}
async function api(action,more={}){
  const response=await fetch('api',{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({node,action,...more}),signal:AbortSignal.timeout(40000)})
  if(response.status===401){logout();throw Error('Zugangsschlüssel prüfen')}
  const data=await response.json()
  if(!response.ok)throw Error(data.error||'Die Anfrage ist fehlgeschlagen.')
  return data
}
function logout(){
  clearOperations()
  resetAccount()
  clearCloud()
  key=''
  $('#key').value=''
  $('#auth').hidden=false
  $('#desk').hidden=$('#logout').hidden=true
  $('dialog').close()
  $('#qr').replaceChildren()
  $('#timeline').replaceChildren()
  $('#send textarea').value=''
  state={}
  selected=''
}
function badge(ok,yes='Online',no='Offline'){return el('em',ok?yes:no,ok?'':'off')}
function draw(){
  const d=state[node]
  if(!d)return
  $('#nodes').replaceChildren(...Object.entries(names).map(([id,name])=>{
    const item=state[id],mem=item.memory
    const count=item.projects?.reduce((sum,p)=>sum+p.sessions.length,0)
    const b=button('',()=>{if(id!==node){node=id;selected='';$('#send textarea').value='';draw()}},node===id?'active':'')
    const top=el('div','','row')
    top.append(el('strong',name),badge(!item.error))
    b.append(top,el('small',item.error?'Keine Verbindung':count+' Sitzungen · '+(item.status==='connected'?'Gekoppelt':'Nicht gekoppelt')),
      el('small',item.error?'Daemon prüfen':(item.login?'Codex aktiv':'Codex-Login offen')+(mem?' · '+mem.used+' MiB':'')))
    return b
  }))
  $('#time').textContent='Stand '+new Date().toLocaleTimeString('de-DE')
  const runners=state.hub.runners||[]
  $('#runners').replaceChildren(...runners.map(r=>{
    const card=el('div','','metric')
    card.append(el('strong',r.id==='build'?'Build':'Test'),el('small',r.host||'Noch kein Rechner'),badge(r.status==='connected','Verbunden',r.status==='disconnected'?'Getrennt':'Unbekannt'))
    return card
  }))
  if(!runners.length)$('#runners').append(el('small','Warte auf die Zentrale …'))
  $('#title').textContent=names[node]
  $('#add').disabled=$('#pair').disabled=!!d.error
  $('#projects').replaceChildren()
  let current
  for(const p of d.projects||[]){
    const box=el('div','','project'),top=el('div','','row')
    const create=button('+ Sitzung',()=>{workspace=p.id;modal('session','Neue Sitzung');$('#name').focus()})
    create.disabled=p.init!=='ready'
    top.append(el('strong',p.name),create)
    box.append(top,el('small',(p.runner||'Lokal')+' · '+(p.init==='ready'?'Bereit':p.init)))
    for(const a of p.sessions){
      if(a.id===selected)current=a
      const b=button(a.title||'Neue Sitzung',()=>{if(selected!==a.id){selected=a.id;$('#send textarea').value='';draw()}},'thread'+(selected===a.id?' active':''))
      b.append(el('small',a.status))
      box.append(b)
    }
    $('#projects').append(box)
  }
  if(!d.projects?.length)$('#projects').append(el('p',d.error?'Dienst noch nicht erreichbar.':'Öffne /workspace oder klone ein GitHub-Projekt.'))
  const previous=$('#models').value
  $('#models').replaceChildren(...(d.modes||[]).map(m=>new Option(m.modelId+' · '+m.providerId,JSON.stringify([m.modelId,m.providerId]))))
  if([...$('#models').options].some(o=>o.value===previous))$('#models').value=previous
  $('#thread').textContent=current?.title||'Sitzung'
  $('#stop').hidden=!current||current.status==='idle'
  $('#send').hidden=!current||!d.modes.length
  $('#notice').textContent=d.error?'Dienst nicht erreichbar.':!d.modes.length?'Kein passendes Modell aktiv. Unter Konten anmelden.':node==='hub'?'Happy führt diese Aufgabe im gewählten Arbeitsbereich aus.':'Das gewählte Modell verarbeitet die Nachrichten dieses Projekts.'
  if(current)historyFor(selected).catch(report)
  else $('#timeline').replaceChildren(el('p','Wähle eine Sitzung oder lege eine neue an.'))
}
async function historyFor(id){
  const target=node
  const result=await api('messages',{id})
  if(selected!==id||target!==node||!key)return
  const pane=$('#timeline')
  const nearEnd=pane.scrollHeight-pane.clientHeight-pane.scrollTop<55||pane.dataset.id!==id
  pane.dataset.id=id
  pane.replaceChildren(...result.messages.map(m=>{
    const row=el('div',m.text,m.role==='user'?'user':'')
    row.prepend(el('small',m.role==='user'?'Du':'Agent'))
    return row
  }))
  if(!result.messages.length)pane.append(el('p','Noch keine Nachrichten.'))
  if(nearEnd)pane.scrollTop=pane.scrollHeight
}
async function refresh(){
  if(!key||reading||page!=="local")return
  reading=true
  try{
    const result=await api('state')
    if(!key)return
    state=result
    $('#auth').hidden=true
    $('#desk').hidden=$('#logout').hidden=false
    draw()
  }finally{reading=false}
}
function modal(id,title){
  $('#heading').textContent=title
  for(const name of ['project','session','qr'])$('#'+name).hidden=id!==name
  $('#modalError').hidden=true
  $('dialog').showModal()
}
function submit(id,fn){
  $('#'+id).onsubmit=async e=>{
    e.preventDefault()
    const b=e.target.querySelector('button')
    b.disabled=true
    try{await fn()}catch(err){if(id==='auth')$('#loginerror').textContent=err.message;else report(err)}
    finally{b.disabled=false;if(id==='schedule')freshness()}
  }
}
submit('auth',async()=>{key=$('#key').value.trim();await refresh();$('#key').value=''})
$('#logout').onclick=logout
$('#refresh').onclick=()=>refresh().catch(report)
$('#close').onclick=()=>$('dialog').close()
$('dialog').onclose=()=>{clearInterval(qrTimer);$('#qr').replaceChildren()}
$('#add').onclick=()=>{
  $('#runner').replaceChildren(new Option('Lokal',''),...state[node].runners.filter(r=>r.status==='connected').map(r=>new Option('Runner · '+r.id,r.id)))
  modal('project','Projekt öffnen')
}
submit('project',async()=>{
  await api('project',{repo:$('#repo').value.trim(),runner:$('#runner').value})
  $('#repo').value=''
  $('dialog').close()
  await refresh()
})
submit('session',async()=>{
  selected=(await api('new',{id:workspace,title:$('#name').value})).id
  $('#name').value=$('#send textarea').value=''
  $('dialog').close()
  await refresh()
})
submit('send',async()=>{
  const [model,provider]=JSON.parse($('#models').value)
  const id=selected,text=$('#send textarea').value
  await api('send',{id,model,provider,text})
  if(id===selected&&text===$('#send textarea').value)$('#send textarea').value=''
  await refresh()
})
$('#stop').onclick=async()=>{
  if(confirm('Lauf und zugehörige Hintergrundprozesse stoppen?')){
    try{await api('abort',{id:selected});await refresh()}catch(e){report(e)}
  }
}
let pairingNow=false,qrTimer
async function newQR(){
  if(pairingNow||!key)return
  const target=node,version=generation,dialog=$('dialog')
  pairingNow=true
  clearInterval(qrTimer)
  const box=$('#qr')
  box.replaceChildren(el('p','Neuer QR-Code wird angefordert …'))
  if(!dialog.open)modal('qr','Happy · '+names[node])
  const retry=button('Neuen QR-Code anfordern',newQR,'primary')
  const active=()=>node===target&&key&&generation===version&&dialog.open&&!box.hidden
  try{
    const data=await api('pair')
    if(!active())return
    if(!data.qr){
      box.replaceChildren(el('p','Dieses Gerät ist bereits eingerichtet. Status · '+data.status))
      return
    }
    const img=new Image(),timer=el('small')
    img.alt='Happy Kopplung'
    img.src='data:image/png;base64,'+data.qr
    const end=Date.now()+data.remaining
    box.replaceChildren(el('p','In der Happy-App zuerst '+location.origin+' als Server wählen. Dann diesen Code in der App scannen.'),img,timer,retry)
    const update=()=>{
      const seconds=Math.floor((end-Date.now())/1000)
      if(!active()||seconds<=0||state[target]?.status==='connected'){
        clearInterval(qrTimer)
        const linked=state[target]?.status==='connected'
        box.replaceChildren(el('p',linked?'Handy gekoppelt.':'Code abgelaufen.'),...(linked?[]:[retry]))
      }else timer.textContent='Noch '+seconds+' Sekunden gültig'
    }
    qrTimer=setInterval(update,500)
    update()
  }catch{
    if(active())box.replaceChildren(el('p','Kein neuer Code verfügbar. Serververbindung prüfen und erneut versuchen.'),retry)
  }finally{pairingNow=false}
}
$('#pair').onclick=newQR
setInterval(()=>{if(!document.hidden&&key)refresh().catch(report)},10000)

let page='local',generation=0,cloudSettings
function clearCloud(){
  generation++
  page='local'
  cloudSettings=null
  $('#boatConfig').reset()
  $('#initial').value=''
  $('#jobs').replaceChildren()
  $('#machines').replaceChildren()
  $('#catalog').replaceChildren()
  $('#cost').textContent=''
  $('#provision').hidden=true
  tabs()
}
function tabs(){
  for(const b of document.querySelectorAll('#tabs button')){
    b.classList.toggle('active',b.dataset.page===page)
    $('#'+b.dataset.page).hidden=b.dataset.page!==page
  }
}
for(const b of document.querySelectorAll('#tabs button'))b.onclick=()=>{
  generation++
  resetAccount()
  page=b.dataset.page
  tabs()
  if(page==='operations')measure().catch(report)
  if(page==='accounts'){targetSelect.value=node;chooseProviders()}
  if(page==='cloud')loadCloud(true).catch(report)
  if(page==='plugins')loadPlugins().catch(report)
  if(page==='local')refresh().catch(report)
}
const boat=(op,params={})=>api('boat',{op,...params})
function operation(label,fn){
  const b=button(label,async()=>{
    b.disabled=true
    try{await fn()}catch(e){report(e)}finally{b.disabled=false}
  })
  return b
}
function paid(label){
  return confirm(label+'? Es können Kosten bei Boat und für Codex entstehen.')
}
async function loadCloud(fill=false){
  const version=generation
  const d=await boat('list')
  if(!key||version!==generation)return
  cloudSettings=d
  $('#cost').textContent=d.connected?
    d.boxes.filter(x=>x.state!=='archived').length+' / '+d.max+' aktiv · '+d.total.toFixed(3)+' USD im Monat'+(d.partial?' · Liste unvollständig':''):
    'Boat verbinden'
  $('#provision').hidden=$('#disconnect').hidden=!d.connected
  if(fill){
    const form=$('#boatConfig')
    for(const k of ['environment','max','minutes','budget'])form.elements[k].value=d[k]
    form.elements.secret.value=''
    $('#settings').open=!d.connected
  }
  $('#jobs').replaceChildren(el('p',d.notice||''),...(d.queue||[]).map(job=>{
    const row=el('div','','row')
    row.append(el('small',job.nonce.slice(0,8)+' · '+job.size+' · wartet bis '+new Date(job.until).toLocaleTimeString()),
      operation('Zurückziehen',async()=>{await boat('cancel',{nonce:job.nonce});await loadCloud()}))
    return row
  }))
  const list=$('#machines')
  const drafts=new Map([...list.querySelectorAll('textarea')].map(t=>[t.dataset.vm,t.value]))
  list.replaceChildren(...d.boxes.map(vm=>{
    const box=el('article','','box'),top=el('div','','row'),buttons=el('div','','actions')
    top.append(el('strong',vm.name||vm.id),el('em',vm.state))
    box.append(top,el('small',[vm.id,vm.type,vm.job,vm.usd!=null?vm.usd.toFixed(3)+' USD':'Kosten offen',
      vm.until?'Auto-Stopp '+new Date(vm.until).toLocaleString('de-DE'):'',vm.snapshot?'Snapshot vorhanden':''].filter(Boolean).join(' · ')))
    const run=async(op,args={})=>{await boat(op,{id:vm.id,...args});await loadCloud()}
    if(vm.state==='archived')buttons.append(operation('Fortsetzen',async()=>{
      if(paid('VM fortsetzen'))await run('resume',{confirm:true})
    }))
    if(vm.snapshot)buttons.append(operation('Klonen',async()=>{
      if(paid('VM mit ihren Daten und ihrer Umgebung klonen'))await run('fork',{confirm:true,size:$('#size').value,nonce:crypto.randomUUID()})
    }))
    if(['ready','idle','running'].includes(vm.state)&&vm.job!=='Wartet auf VM'){
      const t=el('textarea')
      t.placeholder='Auftrag für Codex auf dieser VM'
      t.maxLength=12000
      t.dataset.vm=vm.id
      t.value=drafts.get(vm.id)||''
      box.append(t)
      buttons.append(operation('Codex starten',async()=>{
        if(!t.value.trim()||!paid('Auftrag an Boat senden'))return
        await boat('prompt',{id:vm.id,text:t.value,confirm:true})
        t.value=''
        await loadCloud()
      }),operation('Desktop',async()=>{
        const {url}=await boat('desktop',{id:vm.id})
        if(!key||generation!==version)return
        const link=el('a','Privaten Desktop öffnen ↗')
        Object.assign(link,{href:url,target:'_blank',rel:'noreferrer noopener'})
        buttons.append(link)
        setTimeout(()=>link.remove(),60000)
      }),operation('Unterbrechen',async()=>{
        if(confirm('Alle Agentenaufträge dieser VM unterbrechen?'))await run('interrupt')
      }),operation('Stoppen',async()=>{
        if(confirm('VM mit Snapshot stoppen?'))await run('stop')
      }))
    }
    const log=el('pre')
    log.hidden=true
    buttons.append(operation('Verlauf',async()=>{
      const data=await boat('events',{id:vm.id})
      log.textContent=data.items.map(e=>e.type+'  '+e.text).join('\n')||'Keine Ereignisse'
      log.hidden=false
    }))
    box.append(buttons,log)
    return box
  }))
  if(d.connected&&!d.boxes.length)list.append(el('p','Noch keine VMs dieser Installation.'))
}
submit('boatConfig',async()=>{
  const f=$('#boatConfig').elements
  try{await boat('settings',{key:f.secret.value.trim(),environment:f.environment.value.trim(),max:+f.max.value,minutes:+f.minutes.value,budget:+f.budget.value})}
  finally{f.secret.value=''}
  await loadCloud(true)
})
$('#reloadCloud').onclick=()=>loadCloud().catch(report)
$('#disconnect').onclick=async()=>{
  if(!confirm('Zugang entfernen und wartende Aufträge verwerfen? Laufende VMs bleiben kostenpflichtig und müssen bei Boat gestoppt werden.'))return
  try{await boat('disconnect');await loadCloud(true)}catch(e){report(e)}
}
$('#queue').onclick=$('#launch').onclick=async e=>{
  const text=$('#initial').value.trim(),b=e.currentTarget
  const queue=b.id==='queue'
  if(queue&&!text)return report(Error('Bitte einen Auftrag eingeben.'))
  if(!paid((queue?'Bei freier Kapazität automatisch eine ':'')+'VM mit '+(cloudSettings.environment||'keiner Umgebung')+(text?' und Codex-Auftrag':'')+' starten'))return
  b.disabled=true
  try{
    await boat(queue?'queue':'create',{size:$('#size').value,nonce:crypto.randomUUID(),confirm:true,text})
    $('#initial').value=''
    await loadCloud()
  }catch(err){report(err)}finally{b.disabled=false}
}
for(const [value,label] of Object.entries({...names,desktop:"Happy Desktop · SSH"}))$('#machine').add(new Option(label,value))
async function loadPlugins(){
  const target=$('#machine').value,version=++generation,box=$('#catalog')
  const invoke=(op,args={})=>api('plugins',{node:target,op,...args})
  box.replaceChildren(el('p','Katalog wird geladen …'))
  let d
  try{d=await invoke('list')}catch(e){
    if(key&&version===generation)box.textContent=e.message
    return
  }
  if(!key||version!==generation)return
  box.replaceChildren()
  if(!d.supported){
    box.append(el('strong','Dieser Happy Agent bietet keine Plugin-API an.'),
      el('p','Plugins sind an den jeweiligen Computer gebunden. Boat lässt sich direkt im Tab Boat Cloud einrichten.'),
      el('small','Skills · '+(d.skills.join(', ')||'Keine')))
    return
  }
  box.append(el('small',d.sources.map(s=>s.source+' · '+s.status).join(' / ')))
  for(const [heading,items,remove] of [['Installiert',d.installed,true],['Katalog',d.catalog,false]]){
    box.append(el('h2',heading+' · '+items.length))
    for(const p of items){
      const row=el('div','','row'),info=el('div'),label=remove?'Entfernen':'Installieren'
      info.append(el('strong',p.name),el('small',[p.source,p.version,p.status].filter(Boolean).join(' · ')),el('p',p.description))
      const act=operation(label,async()=>{
        if(!confirm(label+' · '+p.name+' auf '+(names[target]||'Happy Desktop')+'? '+(remove?'Zugehörige Skills werden entfernt.':'Nur vertrauenswürdige Plugins installieren.')))return
        const result=await invoke(remove?'remove':'install',{id:p.id,pluginId:p.pluginId,source:p.source,version:p.version})
        if(!result.ok)throw Error('Plugin-API nicht verfügbar')
        await loadPlugins()
      })
      act.disabled=d.manage===false||!remove&&!p.installable
      row.append(info,act)
      box.append(row)
    }
  }
}
$('#reloadPlugins').onclick=$('#machine').onchange=()=>loadPlugins().catch(e=>{$('#catalog').textContent=e.message})

setInterval(()=>{
  if(!key||page!=='cloud'||document.hidden||!cloudSettings?.connected||$('#settings').open)return
  if($('#machines').contains(document.activeElement)||$('#machines a, #machines pre:not([hidden])'))return
  if(cloudSettings.queue?.length||cloudSettings.boxes.some(vm=>vm.job==='Wartet auf VM'||['provisioning','cloning','archiving','init','provisioned'].includes(vm.state)))
    loadCloud().catch(()=>{})
},15000)

let snapshot,measuring=false,received=0,prReport
const ops=(op,body={})=>api('operations',{op,repo:$('#projectName').value.trim(),...body})
const reasons={paused:'Projektprüfung oder Pause',busy:'Lokaler Auftrag läuft',disk:'Plattenreserve',ram:'RAM-Reserve',cpu:'CPU-Last',worker:'Worker fehlt oder ist belegt',ready:'Kapazität vorhanden',unknown:'Messung fehlt',idle:'Leerlauf','cloud-limit':'Boat-Freigabe oder Limit prüfen'}
const stages={red:'Lokaler Test fehlgeschlagen',waiting:'Wartet',running:'In Arbeit',dispatching:'Übergabe',cloud:'An Boat übergeben · dort prüfen',tested:'Tests bestanden',failed:'Fehlgeschlagen',cancelled:'Abgebrochen',expired:'Abgelaufen',revoked:'Freigabe entzogen',uncertain:'Ausführung unklar · manuell prüfen'}
function clearOperations(){
  snapshot=prReport=null;received=0
  $('#schedule').reset();$('#inspectPr').reset()
  $('#permitPublish').checked=false;$('#cycleDetails').replaceChildren();$('#cycleNotice').textContent=''
  for(const id of ['findings','localJobs','capacity','load','signals','jobStatus'])$('#'+id).replaceChildren()
  $('#scheduleButton').disabled=true
}
function current(){return snapshot?.metrics&&Date.now()-received<20000&&snapshot.pressure!=='unknown'}
function freshness(){
  const live=current()
  $('#fresh').className=live?'':'off'
  $('#fresh').textContent=live?'Gemessen um '+new Date(snapshot.metrics.at).toLocaleTimeString('de-DE'):'Keine aktuelle Messung · Start gesperrt'
  if(!live){
    $('#signals').replaceChildren(el('small','Verbindungsstatus unbekannt'))
    $('#capacity').textContent=$('#load').textContent=''
  }
  $('#cycleDetails').hidden=!live
  const c=snapshot?.cycle,stopped=c?.status==='stopped'
  $('#scheduleButton').disabled=!live||!snapshot?.project||!stopped
  $('#startCycle').disabled=!live||!c?.available||!stopped
  $('#resumeCycle').disabled=!live||c?.status!=='paused'
  $('#pauseCycle').disabled=c?.status!=='active'
  $('#stopCycle').disabled=!c||stopped||c.status==='locked'
  $('#permitPublish').disabled=!c?.writable||!c?.configured||c?.status==='active'
  $('#prune').disabled=!stopped
}
async function measure(){
  if(measuring||!key||page!=='operations')return
  measuring=true
  const v=generation,start=Date.now()
  try{
    const s=await ops('status')
    if(v!==generation||!key)return
    snapshot=s;received=start;showCycle(s.cycle)
    const flags=[['Build',s.links.build],['Test',s.links.test],['Hub gekoppelt',s.links.paired]]
    $('#signals').replaceChildren(...flags.map(([name,value])=>badge(value===true,name+' · Ja',name+(value===false?' · Nein':' · Unbekannt'))))
    const m=s.metrics
    $('#capacity').textContent=m?`${m.cpus} CPUs · Last (1 min) ${m.load.toFixed(2)} · ${m.ram} MiB RAM verfügbar · ${(m.disk/1024).toFixed(1)} GiB im Datenvolume frei`:''
    $('#load').textContent=(reasons[s.pressure]||'Unbekannt')+' · '+(s.project?`Projekt ${s.project} · Worker ${s.worker?'bereit':'belegt oder offline'}`:'Keine Projektfreigabe eingerichtet')
    $('#spill').disabled=!s.cloud
    if(!s.cloud)$('#spill').checked=false
    $('#jobStatus').textContent=`${s.jobs.filter(j=>j.state==='waiting').length} warten · maximal ein lokaler Lauf · ${reasons[s.reason]||'Status offen'}`
    $('#localJobs').replaceChildren(...s.jobs.slice().reverse().map(j=>{
      const row=el('div','','row')
      row.append(el('strong',`#${j.issue} · ${stages[j.state]||'Unbekannt'}`),el('small',new Date(j.created).toLocaleString('de-DE')))
      if(['waiting','running'].includes(j.state))row.append(operation('Abbrechen',async()=>{
        if(confirm(`Issue #${j.issue} abbrechen?`)){await ops('cancel',{id:j.id});await measure()}
      }))
      if(j.state==='tested'){
        row.append(operation('Patch laden',async()=>{
          const r=await ops('result',{id:j.id})
          if(!key||v!==generation)return
          const a=el('a','Patch');a.download=`issue-${j.issue}-${r.base.slice(0,12)}.patch`
          a.href=URL.createObjectURL(new Blob([r.patch],{type:'text/plain'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000)
        }))
        if(j.attempt<2&&!j.cycle)row.append(operation('Korrektur',async()=>{
          const r=prReport
          if(!current()||!r?.blocked||!r.complete||!r.open||r.repo!==s.project||r.number!==+$('#prNumber').value)throw Error('Zuerst den zugehörigen offenen PR mit Befund prüfen.')
          const note=prompt(`PR #${r.number} gehört zu Issue #${j.issue}? Korrekturauftrag eingeben. Der Codex-Lauf kann Kosten verursachen.`)
          if(note){await ops('issue',{issue:j.issue,number:r.number,head:r.head,parent:j.id,note,confirm:true,id:crypto.randomUUID()});await measure()}
        }))
      }
      return row
    }))
  }catch(e){if(v===generation)received=0;throw e}
  finally{measuring=false;freshness()}
}
$('#sample').onclick=()=>measure().catch(report)
setInterval(()=>{if(page==='operations'&&key&&!document.hidden)measure().catch(report)},10000)
setInterval(()=>{if(page==='operations')freshness()},1000)
submit('schedule',async()=>{
  const repo=$('#projectName').value.trim(),cloud=$('#spill').checked
  const selection=[...new Set($('#issues').value.split(',').map(v=>Number(v.trim())))]
  if(!current()||repo!==snapshot.project||selection.length>10||selection.some(n=>!Number.isSafeInteger(n)||n<1))throw Error('Projekt und bis zu zehn Issue-Nummern prüfen.')
  if(!confirm(`${repo} · Nur Issues ${selection.join(', ')} starten? Modellkosten möglich.${cloud?' Bei CPU-/RAM-Überlast kostenpflichtige Boat-VM zulassen und Issue-Inhalt übertragen.':''}`))return
  const version=generation
  for(const issue of selection){
    if(!current()||!key||generation!==version)throw Error('Auswahl unterbrochen. Warteschlange prüfen.')
    await ops('issue',{repo,issue,id:crypto.randomUUID(),confirm:true,cloud,allowCosts:cloud})
    $('#issues').value=selection.slice(selection.indexOf(issue)+1).join(', ')
  }
  $('#spill').checked=false;await measure()
})
$('#prune').onclick=async()=>{
  if(!confirm('Abgeschlossene Aufträge und Patches älter als sieben Tage entfernen?'))return
  try{await ops('prune',{confirm:true});await measure()}catch(e){report(e)}
}
submit('inspectPr',async()=>{
  const version=generation,number=+$('#prNumber').value,repo=$('#projectName').value.trim(),box=$('#findings')
  prReport=null;box.replaceChildren(el('p','Prüfung läuft. Keine Freigabe.'))
  const r=await ops('review',{number,repo})
  if(version!==generation||!key)return
  prReport={...r,number,repo}
  box.replaceChildren(badge(!r.blocked,'Manuelle Entscheidung offen','Gesperrt'),
    el('p',`PR #${number} · ${r.reviews} offene Review-Signale · ${r.threads} offene Diskussionen · Stand ${new Date().toLocaleTimeString()}`),
    ...r.reasons.map(s=>el('p',s)),...r.graphify.map(s=>el('p','Graphify · '+s)),
    ...r.hints.map(h=>el('p',`${h.category} · ${h.path}:${h.line}`)),...r.checks.map(c=>el('p',c.name+' · '+c.status)))
  if(r.head){const a=el('a','Geprüften Stand auf GitHub öffnen ↗');a.href=`https://github.com/${repo}/commit/${r.head}`;a.target='_blank';a.rel='noreferrer';box.append(a)}
})

function showCycle(c){
  const state=$('#cycleState'),repo=snapshot.project
  state.textContent=({active:'Aktiv',paused:'Pausiert',stopped:'Aus',locked:'Geschützt'})[c.status]
  state.className=c.status==='active'?'':'off'
  const timer=c.scanned?' · Scan '+new Date(c.scanned).toLocaleString('de-DE'):''
  const access=!c.configured?' · CI-Pflichtchecks fehlen. Nur lokale Patches möglich.':!c.writable?' · Kein Schreibzugang. Patches verbleiben im Leitstand.':''
  $('#cycleNotice').textContent=c.status==='locked'?c.notice:(!c.available?'Freigegebenes Projekt mit numerischer GitHub-ID erforderlich':c.notice||'Bereit für die ausdrückliche Freigabe')+timer+access
  const details=$('#cycleDetails')
  const link=(where,label)=>Object.assign(el('a',label+' ↗'),{href:`https://github.com/${repo}/${where}`,target:'_blank',rel:'noopener noreferrer'})
  const steps={queued:'Eingeplant',patch:'Getesteter Patch',publishing:'Übernahme läuft',review:'PR-Prüfung',red:'Test fehlgeschlagen',
    manual:'Manuelle Merge-Entscheidung',attention:'Manuell prüfen',limit:'Korrekturlimit erreicht',obsolete:'Auswahl geändert',hold:'Entscheidung nötig'}
  const states={completed:'erledigt',open:'offen',cycle:'Zyklus',failed:'ohne Erfolg geschlossen',missing:'fehlt',unknown:'unklar'}
  const nodes=[]
  if(c.deadline&&c.status!=='stopped')nodes.push(el('small',`Projektbudget · ${c.used}/${c.budget.calls} Aufträge · bis ${new Date(c.deadline).toLocaleString('de-DE')}`))
  const byIssue=new Map((c.items||[]).map(item=>[item.number,item]))
  const rows=c.triage||[]
  for(const [group,title] of [['ready','Startbereit nach Priorität'],['tracked','Aufträge'],['waiting','Wartet auf Vorgänger'],['manual','Nur manuell entsperrbar'],['blocked','Gesperrt']]){
    const section=rows.filter(row=>row.group===group)
    if(group==='tracked')for(const item of byIssue.values())if(!rows.some(r=>r.number===item.number))section.push({number:item.number})
    if(!section.length)continue
    nodes.push(el('h3',`${title} · ${section.length}`))
    for(const row of section){
      const item=byIssue.get(row.number),line=el('div','','issueLine')
      if(row.rank)line.append(el('strong',`${row.rank}.`))
      if(row.priority!=null)line.append(el('small','P'+row.priority))
      line.append(link('issues/'+row.number,'#'+row.number))
      if(row.reason&&!(item?.pr&&row.reason==='Offener PR'))line.append(el('span',row.reason))
      for(const dep of row.dependencies||[])line.append(link('issues/'+dep.number,`Vorgänger #${dep.number} · ${states[dep.state]||'unklar'}`))
      if(row.manualUnlock)line.append(el('strong','Alle Vorgänger erledigt · Sperre in GitHub prüfen'))
      if(item){
        const stage=item.stage==='queued'&&item.jobState?item.jobState:item.stage
        line.append(el('strong',steps[stage]||stages[stage]||'Prüfen'),el('small',`${item.attempt} Korrekturen · ${item.rounds||0}/${c.budget.perIssue} Versuche seit Freigabe`))
        if(item.pr)line.append(link('pull/'+item.pr,`PR #${item.pr}`),link('pull/'+item.pr+'/checks','Checks'))
        if(item.stage==='queued'&&item.step)line.append(el('span',item.step))
        if(item.detail)line.append(el('small','Letzte Diagnose · '+item.detail))
        if(item.reason)line.append(el('span',item.reason))
        if(item.stage==='hold'&&c.status==='active')line.append(operation('Erneut prüfen',async()=>{
          if(!current()||snapshot.project!==repo)throw Error('Messung und Projekt prüfen')
          if(!confirm(`${repo} #${item.number} nach deiner Entscheidung erneut prüfen und bis zu ${c.budget.perIssue} weitere Versuche innerhalb des Projektbudgets zulassen? Modellkosten möglich.`))return
          await ops('retry',{repo,issue:item.number,confirm:true});await measure()
        }))
      }
      nodes.push(line)
    }
  }
  if(!nodes.length&&c.scanned)nodes.push(el('small','Noch keine lokale Liste für diesen Scan verfügbar.'))
  details.replaceChildren(...nodes)
}
for(const op of ['start','pause','resume','stop'])$('#'+op+'Cycle').onclick=async()=>{
  const begin=op==='start'||op==='resume',repo=begin?$('#projectName').value.trim():snapshot?.project
  if(!repo||repo!==snapshot?.project||begin&&!current())return report(Error('Exakten Projektnamen und Messung prüfen.'))
  const publish=begin&&snapshot.cycle.writable&&snapshot.cycle.configured&&$('#permitPublish').checked
  if(!confirm(begin?`${repo} · Alle geeigneten offenen und neuen Issues bis zum Stopp bearbeiten? Maximal 24 lokale Aufträge in vier Stunden und acht pro Issue ohne erneute Entscheidung. Modellkosten möglich. `+
    (publish?'Eigene Branches und PRs erstellen, bei Fortschritt getestete Korrekturen veröffentlichen. Kein Merge.':'Nur getestete Patches ablegen.'):
    `${repo} · ${op==='stop'?'Projektlauf beenden und wartende Laufaufträge abbrechen':'Pausieren, aktive Arbeit abbrechen und wartende Einträge behalten'}? Bereits veröffentlichte Änderungen bleiben bestehen.`))return
  try{
    const c=await ops(op,{repo,confirm:true,publish})
    if(key&&snapshot){snapshot.cycle=c;$('#permitPublish').checked=false;showCycle(c);freshness();await measure()}
  }catch(e){report(e)}
}
const targetSelect=$('#loginTarget'),vendorSelect=$('#vendor'),input=$('#credentialInput')
const providers={codex:'ChatGPT / Codex',claude:'Claude',openrouter:'OpenRouter',mistral:'Mistral'}
for(const [id,name] of Object.entries(names))targetSelect.add(new Option(name,id))
let loginPoll,loginEpoch=0,loginCode=false
function resetAccount(){
  clearTimeout(loginPoll)
  loginEpoch++
  loginCode=false
  input.value=$('#modelId').value=''
  $('#grant').replaceChildren()
  $('#accountStatus').textContent=''
  for(const id of ['beginLogin','credential','cancelLogin','gatewayNote','forgetProvider'])$('#'+id).hidden=true
}
function chooseProviders(){
  vendorSelect.replaceChildren(...Object.entries(providers)
    .filter(([id])=>targetSelect.value==='hub'||['codex','claude'].includes(id))
    .map(([id,label])=>new Option(label,id)))
  account('status')
}
async function account(op){
  const provider=vendorSelect.value,target=targetSelect.value
  const gateway=['openrouter','mistral'].includes(provider)
  const mutation=['save','remove'].includes(op)||(gateway&&op==='code')
  const status=$('#accountStatus')
  if(mutation&&!confirm('Die Zentrale wird neu gestartet. Änderungen jetzt anwenden?'))return
  const version=++loginEpoch
  clearTimeout(loginPoll)
  if(op==='status'||op==='start'||op==='cancel')resetFields()
  function resetFields(){
    input.value=''
    loginCode=false
    $('#grant').replaceChildren()
    $('#credential').hidden=$('#cancelLogin').hidden=$('#forgetProvider').hidden=true
  }
  const body={node:target,provider,op:op==='poll'?'status':op,model:$('#modelId').value.trim(),confirm:mutation}
  if(op==='code')body.code=input.value.trim()
  if(op==='save')body.secret=input.value.trim()
  status.textContent='Verbindung wird geprüft …'
  $('#beginLogin').hidden=true
  $('#gatewayNote').hidden=!gateway
  try{
    const d=await api('account',body)
    if(version!==loginEpoch||!key)return
    if(op==='code'||op==='save')input.value=''
    if(d.restart){
      resetFields()
      status.textContent='Gespeichert. Die Zentrale startet neu. In Kürze den Status prüfen.'
      return
    }
    const waiting=['running','waiting'].includes(d.status)
    const linked=d.linked||d.status==='succeeded'
    const labels={running:'Anmeldung startet …',waiting:'Freigabe ausstehend',failed:'Anmeldung fehlgeschlagen',cancelled:'Anmeldung abgebrochen'}
    status.textContent=d.installed===false?'Anmeldeprogramm fehlt. Stack aktualisieren.':labels[d.status]||(linked?'Verbunden':'Anmeldung offen')
    $('#beginLogin').hidden=waiting||provider==='mistral'||d.installed===false
    $('#cancelLogin').hidden=!waiting
    $('#forgetProvider').hidden=!gateway||!d.linked
    if(d.url){
      const a=el('a',providers[provider]+' öffnen ↗')
      Object.assign(a,{href:d.url,target:'_blank',rel:'noopener noreferrer'})
      $('#grant').replaceChildren(a)
      if(d.userCode)$('#grant').append(el('p','Gerätecode · '+d.userCode))
      if(d.acceptsCode)status.textContent='Anmeldung öffnen und den Freigabecode hier einfügen.'
    }else $('#grant').replaceChildren()
    loginCode=!!d.acceptsCode
    $('#credential').hidden=!gateway&&!loginCode
    $('#modelField').hidden=!gateway
    if(gateway&&op==='status')$('#modelId').value=d.model||(provider==='mistral'?'mistral-large-latest':'')
    $('#fieldTitle').textContent=loginCode?'Freigabecode':d.linked?'API-Schlüssel (leer lassen zum Beibehalten)':'API-Schlüssel'
    if(waiting&&!loginCode)loginPoll=setTimeout(()=>account('poll'),3000)
    if(d.status==='succeeded')status.textContent='Anmeldung erfolgreich. Modelle unter Agenten aktualisieren.'
  }catch(e){
    if(version===loginEpoch){
      status.textContent=({invalid_model:'Modell-ID beim Anbieter prüfen.',provider_rejected:'Zugang oder Freigabecode abgelehnt.',invalid_key:'Schlüssel oder Code prüfen.',login_expired:'Anmeldung abgelaufen. Bitte erneut starten.'})[e.message]||e.message
      $('#beginLogin').hidden=provider==='mistral'
    }
  }
}
targetSelect.onchange=chooseProviders
vendorSelect.onchange=$('#loginCheck').onclick=()=>account('status')
$('#beginLogin').onclick=()=>account('start')
$('#cancelLogin').onclick=()=>account('cancel')
$('#forgetProvider').onclick=()=>account('remove')
submit('credential',()=>account(loginCode?'code':'save'))
