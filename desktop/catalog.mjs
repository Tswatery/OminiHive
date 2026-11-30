import {readFileSync,writeFileSync,renameSync,statSync,realpathSync} from 'node:fs'
import path from 'node:path'
import {binary,names} from './clients.mjs'
import {modelList} from './agents.mjs'
import {normalizeModelEfforts} from './reasoning.mjs'
import {harnessConfigFiles} from './harness-models.mjs'

const ttl=10*60*1000
function stamp(file){
  try{const st=statSync(file);return [realpathSync(file),st.ino,st.size,st.mtimeMs]}catch{return null}
}
function fingerprint(agent){
  const exe=binary(agent)
  if(!Object.hasOwn(names,agent)||!exe)throw Error('未找到本机客户端')
  const configs=harnessConfigFiles(agent)
  return JSON.stringify([stamp(exe),...configs.map(stamp)])
}

function sanitizeRealModels(agent, rawList){
  if(!Array.isArray(rawList))return []
  // Strict policy: drop any empty-id "follow default" placeholder; keep only concrete configured models.
  const real=rawList.filter(m=>typeof m?.id==='string'&&m.id.trim().length>0&&Array.isArray(m.efforts))
  return normalizeModelEfforts(agent,real)
}

export function createCatalog(dir,load=modelList){
  const entries=new Map(),pending=new Map()
  const file=path.join(dir,'model-lists-v3.json')
  try{
    for(const [agent,e] of Object.entries(JSON.parse(readFileSync(file,'utf8')))){
      if(Object.hasOwn(names,agent)&&Array.isArray(e?.list)){
        entries.set(agent,{...e,list:sanitizeRealModels(agent,e.list)})
      }
    }
  }catch{}
  function peek(agent){
    try{
      const entry=entries.get(agent)
      if(entry?.key===fingerprint(agent))return {list:entry.list,reference:false}
    }catch{}
    return {list:[],reference:false}
  }
  function get(agent){
    let key
    try{key=fingerprint(agent)}catch{return Promise.resolve([])}
    const entry=entries.get(agent)
    if(entry?.key===key&&Date.now()-entry.time<ttl)return Promise.resolve(entry.list)
    const running=pending.get(agent)
    if(running?.key===key)return running.promise
    const promise=Promise.resolve().then(()=>load(agent,dir)).then(raw=>{
      const list=sanitizeRealModels(agent,raw)
      if(fingerprint(agent)!==key)throw Error('CLI 配置已变化，请重试')
      entries.set(agent,{key,list,time:Date.now()})
      try{
        writeFileSync(file+'.tmp',JSON.stringify(Object.fromEntries(entries)),{mode:0o600})
        renameSync(file+'.tmp',file)
      }catch{} // In-memory reuse still works if the profile cannot be written.
      return list
    }).finally(()=>{if(pending.get(agent)?.promise===promise)pending.delete(agent)})
    pending.set(agent,{key,promise})
    return promise
  }
  return {peek,get}
}
