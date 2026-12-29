// Framework independent, server-side only. No implicit session, wildcard or fallback role.
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store',...(status===401?{'WWW-Authenticate':'Bearer'}:{})}})
const record=x=>!!x&&typeof x==='object'&&!Array.isArray(x)
const hex=x=>Array.from(x,n=>n.toString(16).padStart(2,'0')).join('')
export const newAgentKey=()=> 'cwagent_'+hex(crypto.getRandomValues(new Uint8Array(32)))
export async function agentDigest(value){
 return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))))
}
export async function readAgentBody(req){
 if(req.headers.get('content-type')?.split(';')[0].trim()!=='application/json'||!req.body)throw Error()
 const reader=req.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true})
 let size=0,value=''
 while(true){
  const part=await reader.read()
  if(part.done)break
  size+=part.value.length
  if(size>262144){await reader.cancel();throw Error()}
  value+=decoder.decode(part.value,{stream:true})
 }
 return JSON.parse(value+decoder.decode())
}
function valid(schema,x){
 if(schema.enum&&!schema.enum.includes(x))return false
 switch(schema.type){
 case 'object':return record(x)&&Object.keys(x).every(k=>Object.hasOwn(schema.properties,k)&&valid(schema.properties[k],x[k]))&&(schema.required||[]).every(k=>Object.hasOwn(x,k))
 case 'array':return x instanceof Array&&x.length<=(schema.maxItems??100)&&x.every(y=>valid(schema.items,y))
 case 'integer':return Number.isSafeInteger(x)&&x>=(schema.minimum??0)&&x<=(schema.maximum??Number.MAX_SAFE_INTEGER)
 case 'string':return typeof x==='string'&&x.length<=(schema.maxLength??20000)&&x.length>=(schema.minLength??0)
 case 'boolean':return typeof x==='boolean'
 default:return false
 }
}
export function createAgentAPI({origin,resource,resolve,tools,serverName='workspace-app',mcpPath='/mcp',apiPath='/api/v1',siteIdentity}){
 if(new URL(origin).origin!==origin||!origin.startsWith('https://')||!resource||typeof resolve!=='function'||!tools?.length)throw Error('Missing agent configuration')
 const catalog=new Map()
 for(const t of tools){
  if(!/^[a-z][a-z0-9_]{0,63}$/.test(t.name)||catalog.has(t.name)||!Array.isArray(t.scopes)||!t.scopes.length||t.scopes.some(s=>typeof s!=='string'||!s)||typeof t.run!=='function'||t.inputSchema?.type!=='object'||t.inputSchema.additionalProperties!==false)throw Error('Invalid agent tool')
  catalog.set(t.name,t)
 }
 return async req=>{
  const url=new URL(req.url),rpc=url.pathname===mcpPath
  if(url.origin!==origin||url.search||req.headers.has('origin')&&req.headers.get('origin')!==origin)return json({error:'origin'},403)
  if(!rpc&&url.pathname!==apiPath)return json({error:'route'},404)
  if(req.method!=='POST')return json({error:'method'},405)
  const auth=req.headers.get('authorization')
  let principal
  try{
   const key=/^Bearer (cwagent_[a-f0-9]{64})$/i.exec(auth||'')?.[1]
   const identity=key?{kind:'key',digest:await agentDigest(key)}:rpc&&!auth&&siteIdentity?await siteIdentity(req):null
   if(identity)principal=await resolve(identity)
  }catch{return json({error:'identity_unavailable'},503)}
  if(!principal||principal.active!==true||principal.resource!==resource||!Array.isArray(principal.scopes)||principal.expires!=null&&!(principal.expires>Date.now()))return json({error:'unauthorized'},401)
  const allowed=t=>t.scopes.every(s=>principal.scopes.includes(s))
  const list=[...catalog.values()].filter(allowed).map(({name,description,inputSchema,readOnly})=>({name,description,inputSchema,annotations:{readOnlyHint:readOnly===true}}))
  let x
  try{x=await readAgentBody(req)}catch{return json({error:'invalid_json'},400)}
  if(!record(x)||rpc&&(x.jsonrpc!=='2.0'||typeof x.method!=='string'))return json({error:'request'},400)
  const reply=result=>json(rpc?{jsonrpc:'2.0',id:x.id,result}:result)
  const error=(code,message,status)=>rpc?json({jsonrpc:'2.0',id:x.id??null,error:{code,message}}):json({error:message},status)
  if(rpc){
   if(x.method.startsWith('notifications/')&&x.id===undefined)return new Response(null,{status:202})
   if(!['number','string'].includes(typeof x.id))return error(-32600,'id',400)
   const versions=['2026-07-28','2025-11-25','2025-06-18','2025-03-26']
   const info={capabilities:{tools:{}},serverInfo:{name:serverName,version:'1.0.0'}}
   if(x.method==='server/discover')return reply({...info,supportedVersions:versions})
   if(x.method==='initialize')return reply({...info,protocolVersion:versions.includes(x.params?.protocolVersion)?x.params.protocolVersion:versions[1]})
   if(x.method==='ping')return reply({})
   if(x.method==='tools/list')return reply({tools:list})
   if(x.method!=='tools/call')return error(-32601,'method',404)
  }else if(x.name==='tools/list')return reply({tools:list})
  const call=rpc?x.params:x,tool=catalog.get(call?.name)
  if(!tool||!allowed(tool))return error(-32602,'forbidden',403)
  const args=call.arguments===undefined?{}:call.arguments
  if(!valid(tool.inputSchema,args))return error(-32602,'arguments',400)
  try{
   const value=await tool.run(args,principal)
   return reply(rpc?{content:[{type:'text',text:JSON.stringify(value??null)}]}:{result:value})
  }catch(e){
   const status=[400,403,404,409,422,429,502,503].includes(e?.status)?e.status:503
   const message='operation_failed_'+status
   return rpc?reply({isError:true,content:[{type:'text',text:message}]}):json({error:message},status)
  }
 }
}
