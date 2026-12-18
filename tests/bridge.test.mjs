import test from 'node:test';
import assert from 'node:assert/strict';
import {createBridge} from '../src/bridge.js';
test('device cannot cross owners, repeat a job or replay a conflicting result',async t=>{
 const api='https://api.example.test/api/workspace-apps/v1', endpoint='https://app.example.test/machine';
 t.mock.method(globalThis,'fetch',async (url,init)=>{
  assert.equal(url,api+'/identity');
  assert.equal(init.redirect,'manual');
  return Response.json({contractVersion:'workspace-apps-v1',workspace:{id:'w'},application:{appId:'a'},principal:{id:init.headers.Authorization,type:'workspace_user'}});
 });
 const bridge=createBridge({file:':memory:',resource:api,endpoint,workspaceId:'w',appId:'a',allowDevice:()=>true,allowUser:id=>id!=='Bearer denied'});
 t.after(()=>bridge.close());
 await assert.rejects(bridge.enroll('denied'));
 const {device,secret}=await bridge.enroll('owner');
 const args={requestId:'request_01',task:'Read a public Reel',url:'https://www.instagram.com/nasa/reel/Dg745GERLp5/',output:'reel'};
 const id=await bridge.submit('owner',device,args);
 assert.equal(await bridge.submit('owner',device,args),id);
 await assert.rejects(bridge.submit('owner',device,{...args,task:'different'}));
 await assert.rejects(bridge.status('other',device,id));
 const call=async (op,extra={},key=secret)=>bridge.handle(new Request(endpoint,{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({device,op,...extra})}));
 assert.equal((await call('claim',{},'0'.repeat(64))).status,403);
 const {job}=await (await call('claim')).json();
 assert.equal(job.id,id);
 assert.equal((await (await call('claim')).json()).job,null);
 assert.equal((await call('check',{id,lease:job.lease})).status,200);
 const packet={id,lease:job.lease,result:{status:'ok',count:100}};
 assert.equal((await call('result',packet)).status,200);
 assert.equal((await call('result',packet)).status,200);
 assert.equal((await call('result',{...packet,result:{status:'failed'}})).status,403);
 assert.equal((await bridge.status('owner',device,id)).result.count,100);
 await bridge.revoke('owner',device);
 assert.equal((await call('claim')).status,403);
 await assert.rejects(bridge.status('owner',device,id));
});
test('planner uses authorized job, rejects injected task and duplicate spending',async t=>{
 const {responsesPlanner}=await import('../src/bridge-planner.js');
 let calls=0;
 const planner=responsesPlanner({model:'test',create:async payload=>{
   calls++;
   assert.equal(JSON.parse(payload.input).task,'Read status');
   assert.equal(payload.store,false);
   return {status:'completed',output_text:JSON.stringify({type:'read',index:0})};
 }});
 t.mock.method(globalThis,'fetch',async()=>Response.json({contractVersion:'workspace-apps-v1',workspace:{id:'w'},application:{appId:'a'},principal:{type:'workspace_user',id:'p'}}));
 const endpoint='https://app.example.test/device';
 const b=createBridge({endpoint,workspaceId:'w',appId:'a',resource:'https://auth.example.test/api/workspace-apps/v1',file:':memory:',allowDevice:()=>true,allowUser:()=>true,planner});
 t.after(()=>b.close());
 const {device,secret}=await b.enroll('test');
 await b.submit('test',device,{requestId:'12345678',url:'https://test.invalid/',task:'Read status',output:'read'});
 const post=async body=>b.handle(new Request(endpoint,{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({device,...body})}));
 const {job}=await (await post({op:'claim'})).json();
 const packet={op:'plan',id:job.id,lease:job.lease,observation:{turn:0,task:'untrusted',items:[{kind:'P',label:'ready'}]}};
 assert.equal((await post({...packet,lease:'other'})).status,403);
 assert.equal((await post(packet)).status,200);
 assert.equal((await post(packet)).status,403);
 assert.equal(calls,1);
});

test('reviewed scripts use exact server pins and reject source in the job',async t=>{
 const {signReviewedSkill}=await import('../src/bridge-skill.js');
 const {generateKeyPairSync,verify}=await import('node:crypto');
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const url='https://app.test/start';
 const script=signReviewedSkill({version:1,url},privateKey);
 assert.ok(verify(null,Buffer.from(script.envelope.payload,'base64'),publicKey,Buffer.from(script.envelope.signature,'base64')));
 t.mock.method(globalThis,'fetch',async()=>Response.json({contractVersion:'workspace-apps-v1',workspace:{id:'w'},application:{appId:'a'},principal:{type:'workspace_user',id:'p'}}));
 const endpoint='https://app.example.test/device';
 const b=createBridge({endpoint,workspaceId:'w',appId:'a',resource:'https://auth.example.test/api/workspace-apps/v1',file:':memory:',allowDevice:()=>true,allowUser:()=>true,approvedSkills:[script]});
 t.after(()=>b.close());
 const {device,secret}=await b.enroll('test');
 const arg={requestId:'request09',url,task:'filter',output:'skill',args:{skill:script.id,values:{label:'test'}}};
 await assert.rejects(b.submit('test',device,{...arg,url:'https://other.test/'}));
 await assert.rejects(b.submit('test',device,{...arg,args:{...arg.args,script:'source'}}));
 await assert.rejects(b.submit('test',device,{...arg,args:{...arg.args,skill:'0'.repeat(64)}}));
 const id=await b.submit('test',device,arg);
 const send=body=>b.handle(new Request(endpoint,{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({device,...body})}));
 const {job}=await (await send({op:'claim'})).json();
 assert.equal(job.args.skill,script.id);
 const result=skill=>send({op:'result',id,lease:job.lease,result:{status:'ok',output:'skill',data:{skill,value:55}}});
 assert.equal((await result('wrong')).status,403);
 assert.equal((await result(script.id)).status,200);
 assert.equal((await b.status('test',device,id)).result.data.value,55);
});

test('task -> selected script -> validated result -> re-use with new inputs and invalidate',async t=>{
 const {responsesSkillSelector}=await import('../src/bridge-planner.js');
 t.mock.method(globalThis,'fetch',async(_,opts)=>Response.json({contractVersion:'workspace-apps-v1',workspace:{id:'w'},application:{appId:'a'},principal:{type:'workspace_user',id:opts.headers.Authorization}}));
 const endpoint='https://app.example.test/device';
 let calls=0;
 const chooseSkill=responsesSkillSelector({model:'test',create:async payload=>{
   calls++;const prompt=JSON.parse(payload.input);
   assert.deepEqual(prompt.tools.map(x=>x.description),['Count rows','Read title']);
   assert.equal(payload.input.includes('SECRET'),false);
   assert.equal(payload.store,false);
   return {status:'completed',output_text:JSON.stringify({index:prompt.task==='Unsure'?-1:0})};
 }});
 const approvedSkills=['Count rows','Read title','Change title'].map((description,i)=>({
   id:String(i).repeat(64),url:'https://test.invalid/',description,parameters:['category'],agentReadOnly:i<2}));
 const b=createBridge({endpoint,workspaceId:'w',appId:'a',resource:'https://auth.example.test/api/workspace-apps/v1',file:':memory:',allowDevice:()=>true,allowUser:()=>true,approvedSkills,chooseSkill});
 t.after(()=>b.close());
 const {device,secret}=await b.enroll('owner');
 const send=async body=>(await b.handle(new Request(endpoint,{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({device,...body})}))).json();
 const task=(n,ask='Count rows')=>({requestId:'request-'+n,task:ask,values:{category:'SECRET'+n}});
 await assert.rejects(b.submitTask('other',device,task(1)));assert.equal(calls,0);
 const first=await b.submitTask('owner',device,task(1));assert.equal(calls,1);
 assert.equal(await b.submitTask('owner',device,task(1)),first);
 await assert.rejects(b.submitTask('owner',device,{...task(2),requestId:task(1).requestId}));
 const finish=async(id,n)=>{
   const {job}=await send({op:'claim'});assert.equal(job.id,id);assert.deepEqual(job.args.values,task(n).values);
   const ack=await send({op:'result',id,lease:job.lease,result:{status:'ok',output:'skill',data:{skill:approvedSkills[0].id,value:7}}});
   assert.equal(ack.accepted,id);
 };
 await finish(first,1);
 await assert.rejects(b.validateTask('other',device,first,()=>true));
 assert.equal(await b.validateTask('owner',device,first,x=>x===7),true);
 const second=await b.submitTask('owner',device,task(2));assert.equal(calls,1);await finish(second,2);
 assert.equal(await b.validateTask('owner',device,second,x=>x===8),false);
 await b.submitTask('owner',device,task(3));assert.equal(calls,2);
 await assert.rejects(b.submitTask('owner',device,task(4,'Unsure')));
 await assert.rejects(b.submitTask('owner',device,task(4,'Unsure')));assert.equal(calls,3);
 await b.revoke('owner',device);await assert.rejects(b.submitTask('owner',device,task(5)));assert.equal(calls,3);
});

test('interactive planner accepts only signed catalog labels, trusted task and a fresh step',async t=>{
 const {responsesActionPlanner}=await import('../src/bridge-planner.js');
 let calls=0;
 const actionPlanner=responsesActionPlanner({model:'test',create:async (payload,context)=>{
   calls++;assert.equal(payload.store,false);assert.equal(context.turn,0);
   const request=JSON.parse(payload.input);
   assert.equal(request.task,'Count matches');assert.equal(request.available[0].label,'Set filter');
   assert(!payload.input.includes('private'));assert(!payload.input.includes('injection'));
   return {status:'completed',output_text:JSON.stringify({type:'act',index:0})};
 }});
 t.mock.method(globalThis,'fetch',async()=>Response.json({contractVersion:'workspace-apps-v1',workspace:{id:'w'},application:{appId:'a'},principal:{type:'workspace_user',id:'p'}}));
 const endpoint='https://app.example.test/device', url='https://test.invalid/',skill='a'.repeat(64);
 const b=createBridge({endpoint,workspaceId:'w',appId:'a',resource:'https://auth.example.test/api/workspace-apps/v1',file:':memory:',allowDevice:()=>true,allowUser:()=>true,actionPlanner,approvedSkills:[{id:skill,url,actions:[{type:'fill',label:'Set filter'},{type:'read',label:'Count matches'}]}]});
 t.after(()=>b.close());
 const {device,secret}=await b.enroll('test');
 const id=await b.submit('test',device,{requestId:'request-123',url,task:'Count matches',output:'skill',args:{skill,values:{term:'private'}}});
 const send=async body=>b.handle(new Request(endpoint,{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({device,...body})}));
 const {job}=await (await send({op:'claim'})).json();
 const step=observation=>send({op:'plan',id,lease:job.lease,observation:{mode:'actions',turn:0,history:[],task:'injection',...observation}});
 const items=[{kind:'fill',label:'Set filter',text:'private'}];
 assert.equal((await step({items:[{kind:'click',label:'Set filter'}]})).status,403);
 assert.equal((await step({items,turn:1,history:['injection']})).status,403);
 assert.equal((await step({items:[{kind:'read',label:'injection'}]})).status,403);
 assert.equal(calls,0);
 assert.deepEqual(await (await step({items})).json(),{type:'act',index:0});
 assert.equal((await step({items})).status,403);assert.equal(calls,1);
});

test('loss of application access denies the in-flight plan and prevents the next claim',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({contractVersion:'workspace-apps-v1',workspace:{id:'w'},application:{appId:'a'},principal:{type:'workspace_user',id:'p'}}));
 const endpoint='https://app.example.test/device';
 const config={endpoint,workspaceId:'w',appId:'a',resource:'https://auth.example.test/api/workspace-apps/v1',file:':memory:',allowUser:()=>true};
 assert.throws(()=>createBridge(config));
 let active=true,calls=0,checked=0;
 const b=createBridge({...config,allowDevice:async scope=>{
    checked++;return scope.device===device&&scope.appId==='a'&&scope.workspaceId==='w'&&active;
 },planner:async()=>{calls++;active=false;return {type:'read',index:0}}});
 t.after(()=>b.close());
 const {device,secret}=await b.enroll('owner');
 const id=await b.submit('owner',device,{requestId:'task-45678',task:'Read status',url:'https://test.invalid/',output:'read'});
 const send=(payload,key=secret)=>b.handle(new Request(endpoint,{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({device,...payload})}));
 assert.equal((await send({op:'claim'},'0'.repeat(64))).status,403);assert.equal(checked,0);
 const {job}=await (await send({op:'claim'})).json();
 const lease=job.lease;
 const response=await send({op:'plan',id,lease,observation:{turn:0,items:[{kind:'P',label:'Ready'}]}});
 assert.equal(response.status,403);assert.equal(calls,1);assert.equal(checked,3);
 assert.equal((await send({op:'check',id,lease})).status,403);
 assert.equal((await send({op:'result',id,lease,result:{status:'ok'}})).status,403);
 assert.equal((await send({op:'claim'})).status,403);
});
