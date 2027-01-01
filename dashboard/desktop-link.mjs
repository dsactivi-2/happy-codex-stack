// Invoked only via docker compose exec -T. SSH carries newline-delimited JSON.
import http from 'node:http'
import {createInterface} from 'node:readline'
const socket='\0happy-desktop-plugins'
const waiting=new Map()
let seq=0
const lines=createInterface({input:process.stdin})
lines.on('line',line=>{
  try{
    const {id,data}=JSON.parse(line)
    waiting.get(id)?.(data)
  }catch{console.error('Ungültige Desktop-Antwort')}
})
const server=http.createServer(async(req,res)=>{
  try{
    let raw=''
    for await(const chunk of req.setEncoding('utf8'))raw+=chunk
    const b=JSON.parse(raw)
    if(b.action!=='plugins'||!['list','install','remove'].includes(b.op))throw Error()
    const id=++seq
    const timer=setTimeout(()=>waiting.get(id)?.({error:'Desktop antwortet nicht'}),16000)
    waiting.set(id,data=>{
      clearTimeout(timer)
      waiting.delete(id)
      res.end(JSON.stringify(data))
    })
    process.stdout.write(JSON.stringify({id,b})+'\n')
  }catch{res.end('{"error":"Ungültige Anfrage"}')}
})
server.on('error',()=>{console.error('Desktop-Socket belegt oder nicht verfügbar');process.exit(1)})
lines.on('close',()=>server.close(()=>process.exit(0)))
server.listen(socket)
