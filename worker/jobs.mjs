// One dedicated worker per stack. No project/home/admin volume is mounted here.
import {withModel} from './broker.mjs'
import {sensitive,source,diagnosis} from '../dashboard/safety.mjs'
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
export function command(file,args,{cwd,env,signal,owner,input='',limit=0,diagnose=false}){
  signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const child=spawn(file,args,{cwd,env,detached:true,...owner,stdio:['pipe',limit||diagnose?'pipe':'ignore',diagnose?'pipe':'ignore']})
    let output=Buffer.alloc(0),overflow=false
    const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL')}catch{}}
    signal.addEventListener('abort',kill,{once:true})
    child.stdin.on('error',()=>{});child.stdin.end(input)
    const capture=part=>{
      if(diagnose){output=Buffer.concat([output,part]).subarray(-65536);return}
      if(output.length+part.length>limit){overflow=true;kill()}
      else output=Buffer.concat([output,part])
    }
    child.stdout?.on('data',capture);child.stderr?.on('data',capture)
    child.once('error',reject)
    child.once('exit',kill)
    child.once('close',code=>{
      signal.removeEventListener('abort',kill)
      if(code===1&&diagnose&&!signal.aborted)reject(Object.assign(Error('test'),{diagnostic:parseFailure(output.toString('utf8'),cwd)}))
      else if(code!==0||overflow||signal.aborted)reject(Error('command'))
      else resolve(output.toString('utf8'))
    })
  })
}
// Discard console output. Only bounded counters, a category and a source location survive.
function parseFailure(text,cwd){
  const normalized=text.replaceAll(cwd+'/','')
  const count=/^# fail (\d+)\s*$/m.exec(normalized)?.[1]
  const category=/SyntaxError\b/.test(text)?'syntax':/ERR_ASSERTION|AssertionError/.test(text)?'assertion':
    /MODULE_NOT_FOUND/.test(text)?'module':/TypeError|error TS\d+/.test(text)?'types':count?'tests':null
  const loc=/(?:^|[\s(])(?:file:\/\/)?((?:src|lib|app|tests?)\/[\w./-]+):([1-9]\d{0,6})(?:[:)\s]|$)/m.exec(normalized)
  return diagnosis({category,failed:Number(count??1),...(loc?{path:loc[1],line:Number(loc[2])}:{})})
}
export function execute(job,{root,allowed,signal,apiKey,pack,owner,run=command,profile='npm'}){
  if(!project(allowed)||job.repo!==allowed||!Number.isSafeInteger(job.issue)||job.issue<1||
    !/^[a-f0-9]{40}$/.test(job.base)||typeof job.text!=='string'||!job.text.trim()||job.text.length>24000||!apiKey)throw Error('job')
  if(sensitive(job.text,[apiKey])||job.previous!==undefined&&(!job.cycle||sensitive(job.previous,[apiKey])||Buffer.byteLength(job.previous)>262144))throw Error('input')
  return isolated(root,async(cwd,home)=>{
    const env={PATH:'/usr/local/bin:/usr/bin:/bin',HOME:home,TMPDIR:home,GIT_TERMINAL_PROMPT:'0',CI:'1'}
    const opts={cwd,env,owner,signal}
    const git=(...args)=>run('git',args,opts)
    await git('init','-q')
    if(!Buffer.isBuffer(pack)||pack.subarray(0,4).toString()!=='PACK')throw Error('pack')
    await run('git',['index-pack','--stdin'],{...opts,input:pack})
    fs.writeFileSync(cwd+'/.git/shallow',job.base+'\n',{flag:'wx',mode:0o644})
    await git('checkout','--detach',job.base)
    const diff=()=>run('git',['diff','--cached','--binary','--no-ext-diff'],{...opts,limit:262144})
    async function checkPaths(){
      const changes=await run('git',['diff','--cached','--raw','--no-abbrev','--no-renames','-z'],{...opts,limit:65536})
      const parts=changes.split('\0');parts.pop()
      if(!parts.length||parts.length>40||parts.length%2)throw Error('scope')
      for(let i=0;i<parts.length;i+=2){
        const modes=/^:(000000|100644) (100644|000000) [a-f0-9]{40} [a-f0-9]{40} ([AMD])$/.exec(parts[i])
        if(!modes||!source(parts[i+1]))throw Error('scope')
      }
    }
    if(job.previous){
      await run('git',['apply','--index','--whitespace=nowarn','-'],{...opts,input:job.previous})
      await checkPaths()
      if(await diff()!==job.previous)throw Error('base')
    }
    if(profile==='npm'&&fs.existsSync(cwd+'/package-lock.json')){
      await run('npm',['ci','--ignore-scripts','--no-audit','--no-fund'],opts)
    }
    let localKey
    await withModel({apiKey,signal},({args,env:local,signal:modelSignal})=>{
      localKey=local.HAPPY_BROKER_TOKEN
      return run('codex',['exec','--ephemeral','--sandbox','workspace-write',...args,'-'],{
        ...opts,signal:modelSignal,input:job.text,env:{...env,...local}})
    })
    // Stage exactly what will be handed off. A test that mutates tracked files invalidates the result.
    await git('add','--all','--','.',':(exclude)node_modules',':(exclude)**/node_modules/**')
    const patch=await diff()
    if(!patch.trim()||sensitive(patch,[apiKey,localKey])||/^GIT binary patch$/m.test(patch))throw Error('patch')
    if(job.cycle)await checkPaths()
    let diagnostic
    try{
      const test={...opts,diagnose:true}
      if(profile==='npm')await run('npm',['test','--offline'],test)
      else if(profile==='node')await run('node',['--test'],test)
      else if(profile==='script')await run('bash',['tests/issue.sh'],test)
      else throw Error('profile')
    }catch(error){
      diagnostic=diagnosis(error.diagnostic)
      if(!job.cycle||!diagnostic||signal.aborted||sensitive(JSON.stringify(diagnostic),[apiKey,localKey]))throw Error('tests')
    }
    await git('diff','--exit-code')
    if(patch!==await diff())throw Error('modified')
    if(diagnostic)return {patch,base:job.base,tested:false,diagnostic}
    return {patch,base:job.base,tested:true}
  },owner)
}
