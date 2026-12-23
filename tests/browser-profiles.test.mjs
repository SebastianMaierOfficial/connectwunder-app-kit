import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createBridge} from '../src/bridge.js';
import {createReelBridge} from '../src/bridge-d1.js';
const endpoint='https://app.invalid/bridge',site='invoices';
const input={requestId:'request_01',task:'Read reel',output:'reel',url:'https://www.instagram.com/reel/abcde/'};
const profile=crypto.randomUUID(),other=crypto.randomUUID();
for(const mode of ['node','d1']) test(mode+' preserves the target across claims, retries, revocation and session results',async t=>{
 const database=new DatabaseSync(':memory:');
 database.exec(readFileSync(new URL('../src/bridge-d1.sql',import.meta.url),'utf8'));
 const db={prepare:q=>({bind:(...args)=>({first:async()=>database.prepare(q).get(...args),run:async()=>database.prepare(q).run(...args)})})};
 t.mock.method(globalThis,'fetch',async(_,o)=>Response.json({contractVersion:'workspace-apps-v1',
   workspace:{id:'w'},application:{appId:'a'},principal:{id:new Headers(o.headers).get('authorization'),type:'workspace_user'}}));
 let calls=0;
 const b=(mode==='node'?createBridge:createReelBridge)({file:':memory:',db,endpoint,
  workspaceId:'w',appId:'a',resource:'https://auth.invalid/api/workspace-apps/v1',allowUser:()=>true,allowDevice:()=>true,
  sessionSites:[{site,url:'https://shop.invalid/invoices'}],
  approvedSkills:[{id:'1'.repeat(64),description:'Read invoice',url:'https://shop.invalid/',parameters:[],agentReadOnly:true}],
  chooseSkill:async()=>{calls++;return 0}});
 t.after(()=>{b.close?.();database.close()});
 const {device,secret}=await b.enroll('owner');
 const send=(body,modern=true)=>b.handle(new Request(endpoint,{method:'POST',headers:{authorization:'Bearer '+secret,
   'content-type':'application/json',...(modern?{'X-CW-Browser-Profiles':'1'}:{})},body:JSON.stringify({device,...body})}));
 const claim=async(modern=true)=>(await (await send({op:'claim'},modern)).json()).job;
 for(const id of [null,'','default','../chrome',false,[],{},profile.toUpperCase()]){
   await assert.rejects(b.submit('owner',device,{...input,browserProfileId:id}));
   await assert.rejects(b.submitSession('owner',device,{site,requestId:'session_01',browserProfileId:id}));
 }
 const a=await b.submit('owner',device,{...input,browserProfileId:profile});
 await assert.rejects(b.submit('owner',device,{...input,browserProfileId:other}));
 await assert.rejects(b.submit('other',device,{...input,browserProfileId:profile}));
 assert.equal((await claim(false)),null);
 const legacy=await b.submit('owner',device,{...input,requestId:'request_02'});
 const first=await claim(false);
 assert.equal(first.id,legacy);assert.equal(first.browserProfileId,undefined);
 const j=await claim();assert.equal(j.id,a);assert.equal(j.browserProfileId,profile);assert.equal(j.url,input.url);
 const fields={id:a,lease:j.lease};
 for(const id of [undefined,other]){
  for(const op of ['check','result'])assert.equal((await send({...fields,op,browserProfileId:id,result:{status:'needs_input',reason:'profile_unavailable'}})).status,403);
 }
 const reply={...fields,op:'result',browserProfileId:profile,result:{status:'needs_input',reason:'profile_unavailable'}};
 assert.equal((await send(reply)).status,200);assert.equal((await send(reply)).status,200);
 assert.equal((await b.status('owner',device,a)).result.reason,'profile_unavailable');
 const s=await b.submitSession('owner',device,{site,requestId:'session_01',browserProfileId:other});
 const job=await claim();assert.equal(job.id,s);assert.equal(job.browserProfileId,other);assert.equal(job.args.site,site);
 const ticket={id:s,lease:job.lease,browserProfileId:other};
 assert.equal((await send({...ticket,op:'check'})).status,200);
 assert.equal((await send({...ticket,op:'result',result:{status:'ok',output:'session',data:{site,state:'signed_in',observed:new Date().toISOString()}}})).status,200);
 if(mode==='node'){
   const task={task:'Read invoice',requestId:'select_01',browserProfileId:profile};
   const taskId=await b.submitTask('owner',device,task);
   await assert.rejects(b.submitTask('owner',device,{...task,browserProfileId:other}));
   const picked=await claim();assert.equal(picked.browserProfileId,profile);
   assert.equal((await send({id:taskId,lease:picked.lease,op:'result',browserProfileId:profile,
     result:{status:'ok',output:'skill',data:{skill:picked.args.skill,value:1}}})).status,200);
   await b.validateTask('owner',device,taskId,()=>true);
   await b.submitTask('owner',device,{...task,requestId:'select_02'});
   await b.submitTask('owner',device,{...task,requestId:'select_03',browserProfileId:other});
   assert.equal(calls,2);
 }
 await b.revoke('owner',device);assert.equal((await send({op:'claim'})).status,403);
});
