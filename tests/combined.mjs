import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'

// No production sockets, provider APIs, workspaces or credentials.
test('account and pairing actions coexist with the isolated operations and read-only telemetry APIs',async t=>{
  const root=fs.mkdtempSync(os.tmpdir()+'/combined-')
  const admin='a'.repeat(40),observer='b'.repeat(40),calls=[]
  fs.mkdirSync(root+'/hub');fs.writeFileSync(root+'/admin.key',admin);fs.writeFileSync(root+'/observer',observer)
  const bridge=http.createServer(async(req,res)=>{
    let body='';for await(const b of req)body+=b
    const data=JSON.parse(body);calls.push(data.action)
    const replies={account:{installed:true,linked:true,status:'idle'},pair:{status:'connected',qr:null},connections:{build:true,test:false,paired:true}}
    res.end(JSON.stringify(replies[data.action]||{error:'unexpected'}))
  }).listen(root+'/hub/api.sock')
  await once(bridge,'listening')
  const reserve=http.createServer().listen(0,'127.0.0.1');await once(reserve,'listening')
  const port=reserve.address().port;reserve.close();await once(reserve,'close')
  const child=spawn(process.execPath,['dashboard/server.mjs'],{env:{STATE_DIR:root,SOCKET_ROOT:root,TELEMETRY_FILE:root+'/observer',BIND:'127.0.0.1',PORT:String(port)}})
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit')}bridge.close();fs.rmSync(root,{recursive:true,force:true})})
  const url=`http://127.0.0.1:${port}/control/`
  let html
  for(let i=0;i<100&&!html;i++){
    try{html=await (await fetch(url)).text()}catch{await sleep(20)}
  }
  assert.ok(html)
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);assert.equal(new Set(ids).size,ids.length)
  for(const tab of ['local','operations','accounts','plugins','cloud']){
    assert.ok(ids.includes(tab));assert.ok(html.includes(`data-page="${tab}"`))
  }
  const post=(key,action,extra={})=>fetch(url+'api',{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},
    body:JSON.stringify({action,node:'hub',op:'status',...extra})})
  for(const op of ['account','pair','operations'])assert.equal((await post(observer,op)).status,401)
  assert.equal((await post(admin,'account',{node:'../'})).status,400);assert.deepEqual(calls,[])
  assert.deepEqual(await (await post(admin,'account',{provider:'codex'})).json(),{installed:true,linked:true,status:'idle'})
  assert.deepEqual(await (await post(admin,'pair')).json(),{status:'connected',qr:null})
  const state=await (await post(admin,'operations')).json();assert.equal(state.cycle.status,'stopped')
  assert.deepEqual(state.links,{build:true,test:false,paired:true})
  const status=await (await fetch(url+'telemetry',{headers:{authorization:'Bearer '+observer}})).json()
  assert.deepEqual(status.links,state.links);assert.deepEqual(calls,['account','pair','connections','connections'])
  assert.equal(status.linked,undefined);assert.equal(status.cycle,undefined)
})
