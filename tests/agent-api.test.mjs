import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createAgentAPI,newAgentKey,agentDigest} from '../src/agent-api.js'
test('API and MCP require a current tenant grant on each call',async()=>{
 const origin='https://example.org',key=newAgentKey(),digest=await agentDigest(key)
 const grant={resource:'one',active:true,scopes:['read']}
 let count=0
 const tools=['read','write'].map(name=>({name,scopes:[name],inputSchema:{type:'object',properties:{},additionalProperties:false},run:()=>++count}))
 const api=createAgentAPI({origin,tools,resource:'one',resolve:x=>x.digest===digest?grant:null})
 const call=(body,token=key,path='/api/v1',headers={})=>api(new Request(origin+path,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},body:JSON.stringify(body)}))
 const read={name:'read'}
 for(const k of ['',newAgentKey()])assert.equal((await call(read,k)).status,401)
 assert.equal((await call(read,key,'/api/v1',{origin:'https://other.test'})).status,403)
 assert.equal((await call({name:'write'})).status,403)
 assert.equal((await call({...read,arguments:{workspace:'two'}})).status,400)
 assert.equal((await call(read)).status,200)
 const mcp=async(method,params)=>(await call({jsonrpc:'2.0',id:1,method,params},key,'/mcp')).json()
 assert.equal((await mcp('tools/list')).result.tools.length,1)
 assert.ok((await mcp('tools/call',{name:'write'})).error)
 assert.equal((await mcp('tools/call',read)).result.content[0].text,'2')
 grant.resource='two'
 assert.equal((await call(read)).status,401)
 grant.resource='one';grant.expires=1
 assert.equal((await call(read)).status,401)
 grant.expires=null;grant.active=false
 assert.equal((await call(read)).status,401)
 assert.equal(count,2)
})
