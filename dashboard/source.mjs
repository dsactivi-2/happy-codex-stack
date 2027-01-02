// Fetch in the trusted service. Only a bounded pack, never credentials or .git/config,
// travels to the isolated worker. No checkout, hooks or project tools run here.
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export async function sourcePack(repo,base,token,signal,localFixture){
  if(!token||!/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo)||repo.includes('..')||!/^[a-f0-9]{40}$/.test(base))throw Error('source')
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'source-'))
  const env={PATH:'/usr/bin:/bin',HOME:cwd,GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:localFixture?'file':'https'}
  const git=(args,extra={},input='')=>new Promise((resolve,reject)=>{
    const child=spawn('git',['-c','core.hooksPath=/dev/null','-c','http.followRedirects=false',...args],
      {cwd,env:{...env,...extra},signal,stdio:['pipe','pipe','ignore']})
    const chunks=[];let bytes=0
    child.stdin.on('error',()=>{});child.stdin.end(input)
    child.stdout.on('data',c=>{bytes+=c.length;if(bytes>24*1024*1024)child.kill();else chunks.push(c)})
    child.on('error',reject).on('close',code=>code!==0||bytes>24*1024*1024?reject(Error('source')):resolve(Buffer.concat(chunks)))
  })
  try{
    await git(['init','--bare','-q'])
    await git(['fetch','--depth=1','--no-tags',localFixture||'https://github.com/'+repo+'.git',base],localFixture?{}:{
      GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.https://github.com/.extraHeader',
      GIT_CONFIG_VALUE_0:'Authorization: Basic '+Buffer.from('x-access-token:'+token).toString('base64')})
    return await git(['pack-objects','--stdout','--revs'],{},base+'\n')
  }finally{fs.rmSync(cwd,{recursive:true,force:true})}
}
