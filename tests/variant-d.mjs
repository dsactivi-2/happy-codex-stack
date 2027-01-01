import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {boatService} from '../dashboard/boat.mjs'
import {plugins} from '../agent/plugins.mjs'
import {randomUUID} from 'node:crypto'

test('Boat scope, job recovery, stop, limits and secrets',async t=>{
  const dir=fs.mkdtempSync(os.tmpdir()+'/happy-')
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const key=randomUUID(),id='bx_abcdef23',calls=[]
  let boxes=[],cost=1
  const fake=async(url,options)=>{
    const path=url.split('/sandboxes')[1],body=options.body&&JSON.parse(options.body)
    calls.push({path,body})
    assert.equal(options.headers.authorization,'Bearer '+key)
    let data={}
    if(!body){
      data={sandboxes:[...boxes.map(s=>({...s,cost:{dollars:cost},desktopUrl:'secret'})),{id:'bx_abcdef24',labels:{}}]}
    }else if(path===''){
      assert.equal(options.headers['Idempotency-Key'].length,36)
      assert.equal(body.ttlSeconds,600)
      assert.equal(body.visibility,'private')
      boxes=[{id,labels:body.labels,state:'provisioning'}]
      data={sandbox:boxes[0]}
    }else if(path.endsWith('/prompt'))data={promptId:'test'}
    return {ok:true,json:async()=>data}
  }
  let boat=boatService(dir,fake)
  assert.equal((await boat({op:'list'})).connected,false)
  await boat({op:'settings',key,max:1,budget:5,minutes:10,environment:'dev'})
  assert.equal(fs.statSync(dir+'/boat.json').mode&0o777,0o600)
  const launch={op:'create',size:'small',nonce:randomUUID(),text:'Check'}
  await assert.rejects(boat(launch),/bestätigen/)
  await boat({...launch,confirm:true})
  await assert.rejects(boat({...launch,confirm:true}),/VM-Limit/)
  await assert.rejects(boat({op:'stop',id:'bx_abcdef24'}),/Unbekannte/)
  await boat.tick()
  assert.equal(calls.filter(c=>c.path.endsWith('/prompt')).length,0)
  boat=boatService(dir,fake)
  boxes[0].state='ready'
  await boat.tick()
  await boat.tick()
  assert.deepEqual(calls.filter(c=>c.path.endsWith('/prompt')).map(c=>c.body),[{provider:'codex',prompt:'Check'}])
  const view=await boat({op:'list'})
  assert.equal(view.boxes.length,1)
  assert.ok(!JSON.stringify(view).includes(key)&&!JSON.stringify(view).includes('secret'))
  const queued={...launch,op:'queue',confirm:true,nonce:randomUUID()}
  await boat(queued)
  await boat.tick()
  assert.equal((await boat({op:'list'})).queue.length,1)
  await boat({op:'cancel',nonce:queued.nonce})
  assert.equal((await boat({op:'list'})).queue.length,0)
  await boat({...queued,nonce:randomUUID()})
  boxes=[]
  boat=boatService(dir,fake)
  await boat.tick()
  assert.equal((await boat({op:'list'})).queue.length,0)
  assert.equal(calls.filter(c=>c.path==='').length,2)
  boxes[0].state='ready'
  await boat.tick()
  assert.equal(calls.filter(c=>c.path.endsWith('/prompt')).length,2)
  cost=5
  await assert.rejects(boat({op:'prompt',text:'again',confirm:true,id}),/Monatsgrenze/)
  await boat({op:'stop',id})
  assert.deepEqual(calls.at(-1).body,{requireDiskRetention:true})
  await boat({op:'disconnect'})
  assert.ok(!fs.readFileSync(dir+'/boat.json','utf8').includes(key))
})
test('Desktop contract, catalog allowlist and disabled endpoints',async()=>{
  const p={pluginId:'boat',source:'public',version:'1',name:'Boat',installable:true}
  const calls=[]
  const call=async(path,data,method)=>{
    calls.push([path,data,method])
    if(path==='plugins/available')return {plugins:[{...p,manifest:'private'}],sources:[]}
    return {plugins:[{...p,id:'plugin123',path:'private'}]}
  }
  assert.ok(!JSON.stringify(await plugins(call,{op:'list'})).includes('private'))
  await assert.rejects(plugins(call,{...p,source:'cluster',op:'install'}))
  await plugins(call,{...p,op:'install'})
  assert.deepEqual(calls.at(-1)[1],{source:'public',pluginId:'boat',version:'1'})
  await plugins(call,{op:'remove',id:'plugin123'})
  assert.deepEqual(calls.at(-1),['plugins/plugin123',{},'DELETE'])
  await assert.rejects(plugins(call,{op:'remove',id:'../'}))
  const missing=async path=>{if(path==='skills')return {skills:[]};throw Error('not_found')}
  assert.equal((await plugins(missing,{op:'list'})).supported,false)
  const team=async path=>{
    if(path==='plugins')return {plugins:[{id:'boat',name:'Boat'}]}
    if(path==='plugins/installations')return {canManage:false,installations:[]}
    throw Error('not_found')
  }
  assert.equal((await plugins(team,{op:'list'})).catalog[0].installable,false)
})

test('Lost create reply is matched by request label even at capacity',async t=>{
  const dir=fs.mkdtempSync(os.tmpdir()+'/happy-recover-')
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  let vm,starts=0,prompts=0
  const api=async(url,options)=>{
    const body=options.body&&JSON.parse(options.body)
    if(url.endsWith('/sandboxes')){
      starts++
      vm={id:'bx_abcdef23',state:'idle',labels:body.labels,cost:{dollars:0}}
      throw Error('Lost response')
    }
    if(url.endsWith('/prompt')){
      prompts++
      assert.equal(body.prompt,'Build')
    }
    return {ok:true,json:async()=>({sandboxes:vm?[vm]:[],promptId:'p'})}
  }
  const service=boatService(dir,api)
  await service({op:'settings',key:randomUUID(),max:1,budget:5,minutes:10,environment:'dev'})
  await assert.rejects(service({op:'create',size:'small',nonce:randomUUID(),text:'Build',confirm:true}),/unbestätigt/)
  const recovered=boatService(dir,api)
  await recovered.tick()
  await recovered.tick()
  assert.deepEqual([starts,prompts],[1,1])
})

test('Team catalog and installed plugins are separate, installation uses the Desktop API',async()=>{
  const call=async(path,body)=>{
    if(path==='plugins')return {plugins:[{id:'boat',version:'1'}]}
    if(path==='plugins/available')throw Error('not_found')
    assert.equal(path,'plugins/installations')
    if(body)assert.deepEqual(body,{plugin:'boat'})
    return {canManage:true,installations:[]}
  }
  const d=await plugins(call,{op:'list'})
  assert.equal(d.installed.length,0)
  assert.equal(d.catalog[0].pluginId,'boat')
  await plugins(call,{...d.catalog[0],op:'install'})
})

test('Older desktop daemon without a catalog remains read-only',async()=>{
  const legacy=async path=>{
    if(path==='plugins')return {plugins:[{id:'abc123',name:'Test'}]}
    throw Error('not_found')
  }
  const d=await plugins(legacy,{op:'list'})
  assert.equal(d.manage,false)
  assert.equal(d.installed[0].name,'Test')
  await assert.rejects(plugins(legacy,{op:'remove',id:'abc123'}),/permission_denied/)
})
