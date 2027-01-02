// One dedicated worker per stack. No project/home/admin volume is mounted here.
import fs from 'node:fs'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'

export const project=s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(s)&&!s.includes('..')
const owned=/^task-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
// The supervisor alone writes the parent and the marker. Reap only on exclusive startup.
export function reap(root){
  if(!fs.lstatSync(root).isDirectory())throw Error('root')
  for(const entry of fs.readdirSync(root,{withFileTypes:true})){
    if(!entry.isDirectory()||!owned.test(entry.name))continue
    const dir=path.join(root,entry.name),mark=dir+'/.owner'
    if(fs.existsSync(mark)&&fs.lstatSync(mark).isFile()&&fs.readFileSync(mark,'utf8')===entry.name)
      fs.rmSync(dir,{recursive:true})
  }
}
export async function isolated(root,run,owner){
  const name='task-'+randomUUID(),dir=path.join(root,name),cwd=dir+'/repo',home=dir+'/home'
  fs.mkdirSync(dir,{mode:0o711})
  try{
    fs.writeFileSync(dir+'/.owner',name,{flag:'wx',mode:0o600})
    for(const d of [cwd,home]){
      fs.mkdirSync(d,{mode:0o700})
      if(owner)fs.chownSync(d,owner.uid,owner.gid)
    }
    return await run(cwd,home)
  }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})}
}
export function command(file,args,{cwd,env,signal,owner,input='',limit=0}){
  signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const child=spawn(file,args,{cwd,env,detached:true,...owner,stdio:['pipe',limit?'pipe':'ignore','ignore']})
    let output=Buffer.alloc(0),overflow=false
    const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL')}catch{}}
    signal.addEventListener('abort',kill,{once:true})
    child.stdin.on('error',()=>{});child.stdin.end(input)
    child.stdout?.on('data',part=>{
      if(output.length+part.length>limit){overflow=true;kill()}
      else output=Buffer.concat([output,part])
    })
    child.once('error',reject)
    child.once('exit',kill)
    child.once('close',code=>{
      signal.removeEventListener('abort',kill)
      if(code!==0||overflow||signal.aborted)reject(Error('command'))
      else resolve(output.toString('utf8'))
    })
  })
}
export function execute(job,{root,allowed,signal,apiKey,credential,owner,run=command,profile='npm'}){
  if(!project(allowed)||job.repo!==allowed||!Number.isSafeInteger(job.issue)||job.issue<1||
    !/^[a-f0-9]{40}$/.test(job.base)||typeof job.text!=='string'||!job.text.trim()||job.text.length>24000||!apiKey)throw Error('job')
  return isolated(root,async(cwd,home)=>{
    const env={PATH:'/usr/local/bin:/usr/bin:/bin',HOME:home,TMPDIR:home,GIT_TERMINAL_PROMPT:'0',CI:'1'}
    const opts={cwd,env,owner,signal}
    const git=(...args)=>run('git',args,opts)
    await git('init','-q')
    const auth=credential?{GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.https://github.com/.extraHeader',
      GIT_CONFIG_VALUE_0:'Authorization: Basic '+Buffer.from('x-access-token:'+credential).toString('base64')}:{}
    await run('git',['fetch','--no-tags','--depth=1','https://github.com/'+allowed+'.git',job.base],{...opts,env:{...env,...auth}})
    await git('checkout','--detach',job.base)
    if(profile==='npm'&&fs.existsSync(cwd+'/package-lock.json')){
      await run('npm',['ci','--ignore-scripts','--no-audit','--no-fund'],opts)
    }
    await run('codex',['exec','--ephemeral','--sandbox','workspace-write','-'],{
      ...opts,input:job.text,env:{...env,CODEX_API_KEY:apiKey}})
    // Stage exactly what will be handed off. A test that mutates tracked files invalidates the result.
    await git('add','--all','--','.',':(exclude)node_modules',':(exclude)**/node_modules/**')
    const patch=await run('git',['diff','--cached','--binary','--no-ext-diff'],{...opts,limit:262144})
    if(!patch.trim())throw Error('empty')
    if(profile==='npm')await run('npm',['test','--offline'],opts)
    else if(profile==='node')await run('node',['--test'],opts)
    else if(profile==='script')await run('bash',['tests/issue.sh'],opts)
    else throw Error('profile')
    await git('diff','--exit-code')
    const after=await run('git',['diff','--cached','--binary','--no-ext-diff'],{...opts,limit:262144})
    if(patch!==after)throw Error('modified')
    return {patch,base:job.base,tested:true}
  },owner)
}
