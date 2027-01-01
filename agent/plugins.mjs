// Happy Desktop uses different APIs for standalone daemons and team catalogs.
// Return selected metadata only. Never forward paths, manifests or credentials.
export async function plugins(call,b){
  const summary=({id,source,pluginId,version,name,status,installable,description})=>
    ({id,source,pluginId,version,name,status,installable,description:description?.slice(0,300)})
  let entries,installed,catalog,team=false,manage=true
  // GET /plugins lists installations on standalone daemons and the catalog on team servers.
  try{entries=(await call('plugins')).plugins}
  catch(e){
    if(e.message!=='not_found')throw e
    return {supported:false,skills:(await call('skills')).skills.map(s=>s.name)}
  }
  try{catalog=await call('plugins/available');installed=entries}
  catch(e){
    if(e.message!=='not_found')throw e
    let data
    try{data=await call('plugins/installations')}
    catch(err){
      if(err.message!=='not_found')throw err
      if(b.op!=='list')throw Error('permission_denied')
      return {supported:true,manage:false,installed:entries.map(summary),catalog:[],
        sources:[{source:'Lokaler Katalog',status:'nicht verfügbar · nur Lesen'}]}
    }
    if(!Array.isArray(data.installations))throw Error('invalid_team_response')
    team=true
    manage=data.canManage===true
    catalog={sources:[{source:'Team',status:'online'}],plugins:entries.map(p=>({
      pluginId:p.id,source:'team',version:p.version,name:p.name||p.id,description:p.description,
      installable:manage&&p.kind!=='feature'
    }))}
    installed=data.installations.map(p=>({id:p.id,name:p.pluginName||p.plugin,source:'team',
      pluginId:p.plugin,status:p.status}))
  }
  if(b.op==='list')return {supported:true,manage,installed:installed.map(summary),
    catalog:catalog.plugins.map(summary),sources:catalog.sources.map(({source,status})=>({source,status}))}
  if(!manage)throw Error('permission_denied')
  const base=team?'plugins/installations':'plugins'
  if(b.op==='remove'){
    if(typeof b.id!=='string'||!installed.some(p=>p.id===b.id)||!/^[a-zA-Z0-9_-]{2,128}$/.test(b.id))throw Error('unknown_plugin')
    await call(base+'/'+b.id,team?undefined:{},'DELETE')
    return {ok:true}
  }
  if(b.op!=='install')throw Error('unknown_action')
  const {source,pluginId,version}=b
  if(!catalog.plugins.some(p=>p.installable&&p.source===source&&p.pluginId===pluginId&&p.version===version))
    throw Error('unknown_plugin')
  // Team API selects by plugin ID only. Source and version were checked against the live catalog.
  await call(base,team?{plugin:pluginId}:{source,pluginId,version})
  return {ok:true}
}
