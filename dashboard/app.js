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
  const response=await fetch('api',{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({node,action,...more}),signal:AbortSignal.timeout(22000)})
  if(response.status===401){logout();throw Error('Zugangsschlüssel prüfen')}
  const data=await response.json()
  if(!response.ok)throw Error(data.error||'Die Anfrage ist fehlgeschlagen.')
  return data
}
function logout(){
  key=''
  $('#key').value=''
  $('#auth').hidden=false
  $('#desk').hidden=$('#logout').hidden=true
  $('dialog').close()
  $('#qr').replaceChildren()
  $('#timeline').replaceChildren()
  $('textarea').value=''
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
    const b=button('',()=>{if(id!==node){node=id;selected='';$('textarea').value='';draw()}},node===id?'active':'')
    const top=el('div','','row')
    top.append(el('strong',name),badge(!item.error))
    b.append(top,el('small',item.error?'Keine Verbindung':count+' Sitzungen · '+(item.status==='connected'?'Gekoppelt':'Nicht gekoppelt')),
      el('small',item.error?'Daemon prüfen':(item.login?'Codex-Login vorhanden':'Login offen')+(mem?' · '+mem.used+' MiB':'')))
    return b
  }))
  $('#time').textContent='Stand '+new Date().toLocaleTimeString('de-DE')
  const runners=state.hub.runners||[]
  $('#runners').replaceChildren(...runners.map(r=>{
    const card=el('div','','metric')
    card.append(el('strong',r.id==='build'?'Build':'Test'),el('small',r.host||'Noch kein Rechner'),badge(r.status==='connected','Verbunden','Getrennt'))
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
      const b=button(a.title||'Neue Sitzung',()=>{if(selected!==a.id){selected=a.id;$('textarea').value='';draw()}},'thread'+(selected===a.id?' active':''))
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
  $('#notice').textContent=d.error?'Dienst nicht erreichbar.':!d.modes.length?'Kein passendes Modell aktiv. Auf dem Server anmelden und den Dienst neu starten.':node==='hub'?'Happy führt diese Aufgabe im gewählten Arbeitsbereich aus.':'Codex CLI verwendet die eigene Sandbox.'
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
  if(!key||reading)return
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
    finally{b.disabled=false}
  }
}
submit('auth',async()=>{key=$('#key').value.trim();await refresh();$('#key').value=''})
$('#logout').onclick=logout
$('#refresh').onclick=()=>refresh().catch(report)
$('#close').onclick=()=>$('dialog').close()
$('dialog').onclose=()=>$('#qr').replaceChildren()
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
  $('#name').value=$('textarea').value=''
  $('dialog').close()
  await refresh()
})
submit('send',async()=>{
  const [model,provider]=JSON.parse($('#models').value)
  const id=selected,text=$('textarea').value
  await api('send',{id,model,provider,text})
  if(id===selected&&text===$('textarea').value)$('textarea').value=''
  await refresh()
})
$('#stop').onclick=async()=>{
  if(confirm('Lauf und zugehörige Hintergrundprozesse stoppen?')){
    try{await api('abort',{id:selected});await refresh()}catch(e){report(e)}
  }
}
$('#pair').onclick=async()=>{
  const target=node
  try{
    const data=await api('pair')
    if(node!==target||!key)return
    modal('qr','Happy · '+names[node])
    $('#qr').append(el('p',data.qr?'In der Happy-App diesen Server auswählen und den QR-Code scannen. Nach Ablauf erneut öffnen.':'Status · '+data.status))
    if(data.qr){const img=new Image();img.alt='Happy Kopplung';img.src='data:image/png;base64,'+data.qr;$('#qr').append(img)}
  }catch(e){report(e)}
}
setInterval(()=>{if(!document.hidden&&key)refresh().catch(report)},10000)
