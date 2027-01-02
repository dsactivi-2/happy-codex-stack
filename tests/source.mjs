import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import {sourcePack} from '../dashboard/source.mjs'
import {command,execute} from '../worker/jobs.mjs'

test('shallow delivery sends a detached snapshot without a remote, GitHub credentials or history',async t=>{
  const root=fs.mkdtempSync(os.tmpdir()+'/src-');t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd:root}).toString().trim()
  git('init','-q');fs.writeFileSync(root+'/source.js','original');git('add','.');git('commit','-qm','first');git('commit','--allow-empty','-qm','head')
  const base=git('rev-parse','HEAD'),repo='test/project',signal=AbortSignal.timeout(6000)
  const pack=await sourcePack(repo,base,'never-delivered',signal,root)
  assert.ok(!pack.includes('never-delivered'))
  const run=async(file,args,opts)=>{
    if(file==='codex'){
      assert.equal(execFileSync('git',['remote'],{cwd:opts.cwd}).length,0)
      assert.equal(execFileSync('git',['rev-list','--count','HEAD'],{cwd:opts.cwd}).toString().trim(),'1')
      fs.writeFileSync(opts.cwd+'/source.js','changed');return
    }
    if(file==='npm')return
    assert.equal(opts.env.GIT_CONFIG_VALUE_0,undefined)
    return command(file,args,opts)
  }
  const result=await execute({repo,base,text:'test',issue:1},{root,allowed:repo,signal,apiKey:'fake',pack,run})
  assert.match(result.patch,/\+changed/)
})
