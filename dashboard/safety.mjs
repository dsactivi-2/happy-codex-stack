// Only source files with simple, unambiguous paths. Never rely on patch headers for policy.
export function source(path){
  if(path.length>200||!/^(src|lib|app|test|tests)\/(?:[a-zA-Z0-9_][a-zA-Z0-9_-]*\/){0,10}[a-zA-Z0-9_][a-zA-Z0-9_-]*(?:\.(?:test|spec))?\.(?:[cm]?js|jsx|tsx?|py|go|rs|java)$/.test(path))return false
  return !path.split(/[/.]/).some(part=>/config|manifest|workflow|jenkins|docker|makefile|^(_*ci|cd|build|dist|vendor|node_modules|scripts?|hooks?|agent[s]?|instructions|claude|copilot|cursor|gemini|package|setup|conftest|sitecustomize|usercustomize|gulpfile|gruntfile|procfile|pipeline[s]?|deploy|release|bootstrap|middleware|instrumentation|proxy)$/i.test(part))
}

// Defense in depth. Unknown credentials cannot be reliably identified by pattern.
export function sensitive(text,keys=[]){
  if(typeof text!=='string')return true
  if(/(?:\bsk-(?:proj-|svcacct-)?[\w-]{15,}|\b(?:gh[pousr]_|github_pat_)[\w-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[^\s]{8,}|\b(?:[\w-]*(?:api[_-]?key|token|password|secret))\s*[:=]\s*["']?[A-Za-z0-9+/_.=-]{8,})/i.test(text))return true
  return keys.some(key=>typeof key==='string'&&key&&[key,Buffer.from(key).toString('base64'),Buffer.from(key).toString('hex'),encodeURIComponent(key)].some(value=>text.includes(value)))
}
export function diagnosis(value){
  if(!value||!['assertion','syntax','module','types','tests'].includes(value.category))return null
  const {category,path,line,failed}=value
  if(!Number.isInteger(failed)||failed<1||failed>100000)return null
  if(path===undefined&&line===undefined)return {category,failed}
  if(typeof path!=='string'||!source(path)||!Number.isInteger(line)||line<1||line>9999999)return null
  return {category,failed,path,line}
}
