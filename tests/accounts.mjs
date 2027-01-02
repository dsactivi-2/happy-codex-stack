import test from 'node:test'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {createHash} from 'node:crypto'
import {pairing} from '../agent/pair.mjs'
import {accounts} from '../agent/accounts.mjs'

const pending=(data,expiresAt=120000)=>({status:'pairing',authorization:{data,expiresAt}})
test('Each click replaces the pending request, even after expiry',async()=>{
  let integration=pending('old',5),n=0
  const fresh=pairing(async path=>{
    if(path.endsWith('/cancel'))integration={status:'idle'}
    if(path.endsWith('/start')&&integration.status==='idle')integration=pending(String(++n))
    return {integration}
  },()=>100)
  const first=fresh()
  await assert.rejects(fresh(),/pair_busy/)
  assert.equal((await first).authorization.data,'1')
  assert.equal((await fresh()).authorization.data,'2')
})
test('Configured devices stay linked, including during cancellation',async()=>{
  const linked={configured:true}
  for(const states of [[linked],[pending('old'),linked]]){
    const fresh=pairing(async path=>{
      assert.ok(!path.endsWith('/start'))
      return {integration:states.shift()}
    })
    assert.equal(await fresh(),linked)
  }
})
test('Never display stale or invalid codes',async()=>{
  for(const result of [pending('same'),pending('new',1),pending(''),pending('new',NaN)]){
    const states=[pending('same'),{status:'idle'},result]
    await assert.rejects(pairing(async()=>({integration:states.shift()}),()=>100)(),/pair_unavailable/)
  }
})
test('Native Claude login only forwards allowed links and public fields',async()=>{
  const authorization={url:'https://claude.ai/login',acceptsCode:true}
  const call=async()=>({providerSignIn:{account:{token:'private'},operation:{status:'waiting',authorization}}})
  const login=accounts({call,role:'agent'})
  const b={provider:'claude',op:'start'}
  const response=await login.handle(b)
  assert.ok(response.acceptsCode)
  assert.ok(!JSON.stringify(response).includes('private'))
  authorization.url='https://claude.ai.example.org'
  await assert.rejects(login.handle(b),/invalid_login_url/)
  await assert.rejects(login.handle({provider:'mistral',op:'status'}),/invalid_request/)
})
test('Hub validates model, uses single-use PKCE and keeps keys out of responses',async t=>{
  const home=fs.mkdtempSync(os.tmpdir()+'/happy-provider-')
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  fs.writeFileSync(home+'/.happy-gateways.json.new','interrupted')
  let challenge,restarts=0,offline=true
  const request=async(url,opts)=>{
    if(url.endsWith('/auth/keys')){
      if(offline)throw Error('offline')
      const {code_verifier}=JSON.parse(opts.body)
      assert.equal(createHash('sha256').update(code_verifier).digest('base64url'),challenge)
      return Response.json({key:'secret-key'})
    }
    if(!url.startsWith('https://openrouter.ai/')||opts.headers)assert.equal(opts.headers.authorization,'Bearer secret-key')
    return Response.json({data:[{id:'model'}]})
  }
  const {handle}=accounts({home,role:'hub',request,restart:()=>restarts++})
  const auth=await handle({provider:'openrouter',op:'start'})
  challenge=new URL(auth.url).searchParams.get('code_challenge')
  const b={provider:'openrouter',op:'code',code:'test-code',model:'model',confirm:true}
  await assert.rejects(handle({...b,model:'unknown'}),/invalid_model/)
  await assert.rejects(handle(b),/offline/)
  offline=false
  assert.deepEqual(await handle(b),{restart:true})
  await assert.rejects(handle(b),/login_expired/)
  const save={...b,op:'save',provider:'mistral',secret:'secret-key'}
  await assert.rejects(handle({...save,model:'missing'}),/invalid_model/)
  await handle(save)
  assert.deepEqual(await handle({provider:'mistral',op:'status'}),{linked:true,model:'model'})
  assert.equal(fs.statSync(home+'/.happy-gateways.json').mode&0o777,0o600)
  assert.equal(restarts,2)
})

test('Status reaches the daemon token lookup even without the pairing module',t=>{
  const home=fs.mkdtempSync(os.tmpdir()+'/happy-manage-')
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  fs.copyFileSync(new URL('../agent/manage.mjs',import.meta.url),home+'/manage.mjs')
  const result=spawnSync(process.execPath,[home+'/manage.mjs','status'],{env:{HOME:home},encoding:'utf8'})
  assert.equal(result.status,1)
  assert.match(result.stderr,/ENOENT.*agent[/]token/)
})

test('Independent handlers merge overlapping saves and allow status during validation',async t=>{
  const home=fs.mkdtempSync(os.tmpdir()+'/happy-parallel-')
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const options={home,role:'hub',restart(){},call:async()=>({providerSignIn:{account:{}}}),
    request:async()=>Response.json({data:[{id:'model'}]})}
  const first=accounts(options),second=accounts(options)
  const save={op:'save',confirm:true,model:'model',secret:'test-secret'}
  const pending=first.handle({...save,provider:'openrouter'})
  const status=first.handle({op:'status',provider:'codex'})
  await Promise.all([pending,second.handle({...save,provider:'mistral'})])
  assert.equal((await status).linked,true)
  for(const provider of ['openrouter','mistral'])assert.ok((await first.handle({op:'status',provider})).linked)
})
