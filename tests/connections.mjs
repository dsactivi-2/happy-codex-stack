import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {pressure,resources,connection} from '../dashboard/health.mjs'

test('Hub socket and CLI report only runner flags even without workspaces or pairing',async t=>{
  const home=fs.mkdtempSync(os.tmpdir()+'/bridge-')
  const dir=home+'/.happy/agent/',root=home+'/hub'
  for(const d of [dir,home+'/happy/config',root+'/join-build',root+'/join-test'])fs.mkdirSync(d,{recursive:true})
  fs.writeFileSync(dir+'token','fixture')
  const paths=[]
  let runners=['build','test'].map(id=>({id,status:'connected',machine:{hostname:'private'}}))
  const daemon=http.createServer((req,res)=>{
    paths.push(req.url)
    if(req.url==='/v0/providers/codex/sign-in')return res.end(JSON.stringify({providerSignIn:{account:{fixture:true},installed:true}}))
    if(req.url==='/v0/providers/claude/sign-in')return res.end(JSON.stringify({providerSignIn:{installed:true}}))
    if(req.url==='/v0/workspaces')return res.end(JSON.stringify({workspaces:[]}))
    if(req.url==='/v0/config')return res.end(JSON.stringify({config:{providers:{},models:{}}}))
    if(req.url==='/v0/runners')return res.end(JSON.stringify({runners}))
    if(req.url==='/v0/integrations/happy')return res.end(JSON.stringify({integration:{status:'unpaired'}}))
    res.writeHead(500).end('{}')
  }).listen(dir+'server.sock')
  await once(daemon,'listening')
  const child=spawn(process.execPath,['agent/bridge.mjs'],{env:{HOME:home,BRIDGE_DIR:root,ROLE:'hub',BRIDGE_ONLY:'1'}})
  t.after(()=>{child.kill();daemon.close();fs.rmSync(home,{recursive:true,force:true})})
  for(let i=0;i<100&&!fs.existsSync(root+'/api.sock');i++)await sleep(20)
  async function read(code,expected){
    const cli=spawn(process.execPath,['dashboard/runners.mjs'],{env:{SOCKET_ROOT:home}})
    let value='';cli.stdout.on('data',part=>value+=part)
    assert.equal((await once(cli,'close'))[0],code)
    assert.deepEqual(JSON.parse(value),expected)
  }
  await read(0,{build:true,test:true})
  runners[1].status='disconnected'
  await read(1,{build:true,test:false})
  runners.push(runners[0]);await read(2,{build:null,test:false})
  assert.deepEqual(paths,Array(3).fill('/v0/runners'))
  const bridge=(_,body)=>new Promise((resolve,reject)=>{
    const req=http.request({socketPath:root+'/api.sock',method:'POST'},res=>{let raw='';res.on('data',c=>raw+=c);res.on('end',()=>resolve(JSON.parse(raw)))})
    req.on('error',reject).end(JSON.stringify(body))
  })
  assert.deepEqual(await connection(bridge),{build:null,test:false,paired:false})
  assert.deepEqual(paths.slice(3).sort(),['/v0/integrations/happy','/v0/runners'])
  assert.deepEqual(await bridge('hub',{action:'account',provider:'codex',op:'status'}),{linked:true,installed:true,status:'idle'})
  assert.deepEqual(await bridge('hub',{action:'account',provider:'claude',op:'status'}),{linked:false,installed:true,status:'idle'})
  const state=await bridge('hub',{action:'state'})
  assert.equal(state.login,true)
  assert.deepEqual(state.runners,[{id:'build',status:'unknown'},{id:'test',status:'disconnected',host:'private'}])
  runners=[{id:'test',status:'connected'},{id:'test',status:'disconnected'},{id:'build'},null]
  await read(2,{build:null,test:null})
  assert.deepEqual((await bridge('hub',{action:'state'})).runners,[{id:'build',status:'unknown'},{id:'test',status:'unknown'}])
  assert.ok((await bridge('hub',{action:'project',runner:'test'})).error)
  assert.ok(!paths.includes('/v0/projects'))
  assert.deepEqual(await connection(async()=>{throw Error()}),{build:null,test:null,paired:null})
})

test('host sample, disk, RAM, CPU and stale data',()=>{
  assert.ok(resources('.')?.ram>0)
  const r={at:1000,load:0.5,disk:6000,ram:4096,cpus:4}
  for(const [fields,result] of [[{},'ready'],[{at:0},'unknown'],[{ram:2048},'ram'],[{disk:0},'disk'],[{load:3},'cpu'],[{ram:NaN},'unknown']])assert.equal(pressure({...r,...fields},21000),result)
})
