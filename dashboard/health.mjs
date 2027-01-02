import fs from 'node:fs'
import os from 'node:os'

export function resources(root,now=Date.now()){
  try{
    const ram=Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo','utf8'))[1])/1024
    const disk=fs.statfsSync(root)
    return {at:now,cpus:os.availableParallelism(),load:os.loadavg()[0],ram:Math.floor(ram),
      disk:Math.floor(disk.bavail*disk.bsize/1048576)}
  }catch{return null}
}
export function pressure(r,now=Date.now()){
  if(!r||![r.at,r.cpus,r.load,r.ram,r.disk].every(n=>Number.isFinite(n)&&n>=0)||
    !r.cpus||r.at>now||now-r.at>20000)return 'unknown'
  if(r.disk<5120)return 'disk'
  if(r.ram<3072)return 'ram'
  if(r.load>=r.cpus*0.75)return 'cpu'
  return 'ready'
}
export async function connection(bridge){
  const value=await bridge('hub',{action:'connections'}).catch(()=>null)
  const flag=v=>typeof v==='boolean'?v:null
  return {build:flag(value?.build),test:flag(value?.test),paired:flag(value?.paired)}
}
