// Happy /start may join a pending request. Never unlink a configured account here.
export function pairing(call,now=Date.now){
  const path='integrations/happy'
  let running=false,last
  return async function fresh(){
    if(running)throw Error('pair_busy')
    running=true
    try{
      let {integration:state}=await call(path)
      if(state.configured)return state
      const previous=state.authorization?.data
      if(state.status==='pairing'){
        state=(await call(path+'/cancel',null)).integration
        if(state.configured)return state
        if(state.status==='pairing')throw Error('pair_busy')
      }
      const {integration}=await call(path+'/start',null)
      if(integration.configured)return integration
      const a=integration.authorization
      if(integration.status!=='pairing'||!a?.data||a.data===previous||a.data===last||
         !Number.isFinite(a.expiresAt)||a.expiresAt<=now())throw Error('pair_unavailable')
      last=a.data
      return integration
    }finally{running=false}
  }
}
