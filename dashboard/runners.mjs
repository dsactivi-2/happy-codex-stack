import http from 'node:http'
// Suitable for monitoring. Do not print the daemon response, even on errors.
const unknown=()=>{console.log(JSON.stringify({build:null,test:null}));process.exitCode=2}
const req=http.request({socketPath:(process.env.SOCKET_ROOT||'/links')+'/hub/api.sock',method:'POST',signal:AbortSignal.timeout(16000)},res=>{
  let raw=''
  res.on('data',chunk=>{raw+=chunk;if(raw.length>256)req.destroy(Error())})
  res.on('error',()=>{})
  res.on('end',()=>{
    try{
      const {build,test}=JSON.parse(raw)
      if(res.statusCode!==200||![build,test].every(v=>typeof v==='boolean'))return unknown()
      console.log(JSON.stringify({build,test}))
      process.exitCode=build&&test?0:1
    }catch{unknown()}
  })
})
req.on('error',unknown).end(JSON.stringify({action:'runners'}))
