// Compare the same registry snapshot policy for the PR and its base. The stack
// installs its two npm tools globally, without package.json in the repository.
import {execFileSync,spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

function dependencies(ref){
  const result={}
  for(const file of ['agent/Dockerfile','relay/Dockerfile']){
    const content=ref?execFileSync('git',['show',ref+':'+file],{encoding:'utf8'}):readFileSync(file,'utf8')
    const matches=[...content.matchAll(/^RUN npm install -g (\S+)@(\d+\.\d+\.\d+) &&/gm)]
    if(matches.length!==1)throw Error('Check package extraction in '+file)
    const [,name,version]=matches[0]
    result[name]=version
  }
  return result
}
function audit(deps){
  const cwd=mkdtempSync(join(tmpdir(),'stack-audit-'))
  try{
    writeFileSync(join(cwd,'package.json'),JSON.stringify({private:true,dependencies:deps}))
    execFileSync('npm',['install','--ignore-scripts','--package-lock-only','--no-audit'],{cwd})
    const result=spawnSync('npm',['audit','--json'],{cwd,encoding:'utf8'})
    const report=JSON.parse(result.stdout)
    if(![0,1].includes(result.status)||report.error||report.auditReportVersion!==2)throw Error('npm audit failed')
    console.log(deps,report.metadata.vulnerabilities)
    const lock=JSON.parse(readFileSync(join(cwd,'package-lock.json')))
    const issues=new Map()
    for(const entry of Object.values(report.vulnerabilities)){
      for(const item of entry.via.filter(v=>typeof v==='object')){
        for(const path of entry.nodes){
          const key=[item.url,entry.name,lock.packages[path].version,item.severity].join(' ')
          issues.set(key,item)
        }
      }
    }
    return issues
  }finally{rmSync(cwd,{recursive:true,force:true})}
}
const ref=process.argv[2]
if(ref&&!/^[a-f0-9]{40}$/.test(ref))throw Error('Invalid base revision')
const base=ref?audit(dependencies(ref)):new Map()
const current=audit(dependencies())
for(const [key,item] of current){
  const existing=base.has(key)
  console.log(existing?'BASE':'NEW',key,item.title)
  if(item.severity==='critical'||(!existing&&item.severity==='high'))process.exitCode=1
}
