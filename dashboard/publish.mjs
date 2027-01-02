import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute, join} from 'node:path'
import {pathToFileURL} from 'node:url'

const check=ok=>{if(!ok)throw Error('Veröffentlichung prüfen')}
const positive=n=>Number.isSafeInteger(n)&&n>0
const sha=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s)
const text=s=>!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s)
const maxPatch=262144
const author='Happy Dashboard', email='dashboard@users.noreply.github.com'

// Only source files with simple, unambiguous paths. Never rely on patch headers for policy.
export function source(path){
  if(path.length>200||!/^(src|lib|app|test|tests)\/(?:[a-zA-Z0-9_][a-zA-Z0-9_-]*\/){0,10}[a-zA-Z0-9_][a-zA-Z0-9_-]*(?:\.(?:test|spec))?\.(?:[cm]?js|jsx|tsx?|py|go|rs|java)$/.test(path))return false
  return !path.split(/[/.]/).some(part=>/config|manifest|workflow|jenkins|docker|makefile|^(_*ci|cd|build|dist|vendor|node_modules|scripts?|hooks?|agent[s]?|instructions|claude|copilot|cursor|gemini|package|setup|conftest|sitecustomize|usercustomize|gulpfile|gruntfile|procfile|pipeline[s]?|deploy|release|bootstrap|middleware|instrumentation|proxy)$/i.test(part))
}

// Keep Git and its HTTPS helper in one cancellable process group. Discard all
// diagnostics, including any data returned by the remote or copied from a patch.
function gitRunner(cwd,signal,local,token){
  const env={PATH:'/usr/bin:/bin',HOME:cwd,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:local?'file':'https',GIT_ATTR_NOSYSTEM:'1',
    GIT_AUTHOR_NAME:author,GIT_COMMITTER_NAME:author,GIT_AUTHOR_EMAIL:email,GIT_COMMITTER_EMAIL:email}
  return (args,input='',limit=maxPatch)=>new Promise((resolve,reject)=>{
    signal.throwIfAborted()
    const network=!local&&['fetch','push'].includes(args[0])
    // The literal helper contains only a variable reference. Neither argv nor
    // Git configuration contains the credential, including on noexec tmpfs.
    const auth=network?['-c','credential.helper=!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$PUBLISH_TOKEN"; fi; }; f']:[]
    const child=spawn('git',['-c','http.followRedirects=false','-c','core.hooksPath=/dev/null',...auth,...args],{
      cwd,detached:true,stdio:['pipe','pipe','ignore'],
      env:network?{...env,PUBLISH_TOKEN:token}:env})
    const chunks=[]
    let bytes=0
    function kill(){if(child.pid)try{process.kill(-child.pid,'SIGKILL')}catch{}}
    signal.addEventListener('abort',kill,{once:true})
    child.stdin.on('error',()=>{});child.stdin.end(input)
    child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>limit)kill();else chunks.push(chunk)})
    child.once('error',()=>reject(Error()))
    child.once('close',code=>{
      signal.removeEventListener('abort',kill)
      if(code!==0||bytes>limit||signal.aborted)return reject(Error())
      try{resolve(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)))}catch{reject(Error())}
    })
  })
}

async function checkedTree(git,base,patch){
  await git(['read-tree',base])
  await git(['apply','--cached','--whitespace=nowarn','-'],patch)
  const diff=['diff','--cached','--no-ext-diff','--no-textconv','--no-renames']
  const fields=(await git([...diff,'--raw','--no-abbrev','-z',base,'--'])).split('\0')
  check(fields.pop()===''&&fields.length>0&&fields.length<=40&&fields.length%2===0)
  const paths=new Set()
  let bytes=0
  for(let i=0;i<fields.length;i+=2){
    const match=/^:(\d{6}) (\d{6}) ([a-f0-9]{40}) ([a-f0-9]{40}) ([AMD])$/.exec(fields[i])
    const path=fields[i+1]
    check(match&&source(path)&&!paths.has(path.toLowerCase()))
    paths.add(path.toLowerCase())
    const [,before,after,oldBlob,newBlob,status]=match
    check(before===(status==='A'?'000000':'100644')&&after===(status==='D'?'000000':'100644'))
    for(const blob of [oldBlob,newBlob]){
      if(blob==='0'.repeat(40))continue
      const data=await git(['cat-file','blob',blob],'',524288)
      bytes+=Buffer.byteLength(data)
      check(bytes<=2097152&&text(data))
    }
  }
  // Reject skipped hunks, binary encodings, renames and ambiguous/noncanonical headers.
  // The worker uses the same Git diff format. Object ID abbreviation length may vary.
  const canonical=await git([...diff,'--binary',base,'--'])
  const normalize=s=>s.replace(/^index [a-f0-9]{4,40}\.\.[a-f0-9]{4,40}(?= |$)/gm,'index')
  check(!/^GIT binary patch$/m.test(canonical)&&normalize(canonical)===normalize(patch))
  const tree=(await git(['write-tree'])).trim()
  check(sha(tree))
  return tree
}

// The first argument is a snapshot from the trusted queue. Only patch bytes
// originate at the worker. The second argument must never come from a request.
export async function publish({repo,repoId,issue,base,defaultBranch,branch,patch,digest,pr},
  {allowed,allowedId,writeToken,request=fetch,signal,guard,transport}){
  check(repo===allowed&&typeof repo==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(repo)&&!repo.includes('..'))
  check(positive(repoId)&&(repoId===allowedId||String(repoId)===allowedId)&&positive(issue)&&sha(base))
  check(typeof defaultBranch==='string'&&/^[a-zA-Z0-9_][a-zA-Z0-9_.\/-]{0,199}$/.test(defaultBranch)&&!defaultBranch.includes('..'))
  check(typeof branch==='string'&&branch!==defaultBranch&&branch.startsWith(`happy/issues/${issue}-`)&&
    /^happy\/issues\/[1-9]\d*-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(branch))
  check(pr==null||positive(pr))
  check(typeof patch==='string'&&patch.length>0&&Buffer.byteLength(patch)<=maxPatch&&patch.isWellFormed()&&text(patch)&&
    !/^GIT binary patch$/m.test(patch)&&createHash('sha256').update(patch).digest('hex')===digest)
  check(typeof guard==='function'&&typeof writeToken==='string'&&/^[\x21-\x7e]+$/.test(writeToken))
  const local=transport!==undefined
  check(!local||(typeof transport==='string'&&isAbsolute(transport)&&request!==fetch))
  const url=local?pathToFileURL(transport).href:`https://github.com/${repo}.git`
  const timeout=AbortSignal.timeout(120000)
  signal=signal?AbortSignal.any([signal,timeout]):timeout
  const ref=`refs/heads/${branch}`, title=`Issue #${issue}`, body=`Closes #${issue}`
  async function api(path,data){
    signal.throwIfAborted()
    const response=await request(`https://api.github.com/repos/${repo}${path}`,{
      method:data?'POST':'GET',redirect:'error',signal,
      headers:{Accept:'application/vnd.github+json',Authorization:`Bearer ${writeToken}`,'Content-Type':'application/json'},
      body:data?JSON.stringify(data):undefined})
    check(response.status===(data?201:200))
    return response.json()
  }
  const same=r=>r?.id===repoId&&r.full_name===repo
  function verifyPull(p,head){
    check(positive(p.number)&&(pr==null||p.number===pr)&&p.state==='open'&&p.merged===false&&
      same(p.head?.repo)&&p.head.ref===branch&&p.head.sha===head&&same(p.base?.repo)&&p.base.ref===defaultBranch)
  }
  async function verifyTarget(){
    const r=await api('')
    check(same(r)&&r.default_branch===defaultBranch)
    if(pr!=null)verifyPull(await api(`/pulls/${pr}`),base)
    else{
      const current=await api(`/git/ref/heads/${defaultBranch}`)
      check(current.ref===`refs/heads/${defaultBranch}`&&current.object?.type==='commit'&&current.object.sha===base)
    }
  }
  let cwd
  try{
    await verifyTarget()
    cwd=await mkdtemp(join(tmpdir(),'happy-publish-'))
    const git=gitRunner(cwd,signal,local,writeToken)
    await git(['init','-q','--template='])
    await git(['check-ref-format','--branch',defaultBranch])
    await git(['fetch','--no-tags','--no-recurse-submodules','--no-write-fetch-head','--depth=1',url,base])
    check((await git(['cat-file','-t',base])).trim()==='commit')
    const tree=await checkedTree(git,base,patch)
    const head=(await git(['commit-tree',tree,'-p',base,'-m',title])).trim()
    check(sha(head))
    await verifyTarget()
    await guard()
    // The sole parent is exactly the lease for corrections. An empty lease
    // requires a new ref. Git also exits zero for a no-op, so check porcelain.
    const pushed=await git(['push','--porcelain','--no-verify',`--force-with-lease=${ref}:${pr==null?'':base}`,url,`${head}:${ref}`])
    check(pushed.split('\n').some(line=>line.startsWith(`${pr==null?'*':' '}\t${head}:${ref}\t`)))
    let pull
    if(pr==null){
      await verifyTarget()
      await guard()
      pull=await api('/pulls',{title,body,head:branch,base:defaultBranch})
    }else pull=await api(`/pulls/${pr}`)
    verifyPull(pull,head)
    signal.throwIfAborted()
    return {number:pull.number,head,branch}
  }catch{throw Error('Veröffentlichung prüfen')}
  finally{if(cwd)await rm(cwd,{recursive:true,force:true,maxRetries:3})}
}
