import {generateKeyPairSync} from 'node:crypto';
import {signBridgeExtension} from '../src/bridge-skill.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createBridge} from '../src/bridge.js';
import {createSessionBridge,createReelBridge} from '../src/bridge-d1.js';
import {sessionState} from '../src/bridge-session.mjs';
const sessionSites=[{site:'orders',url:'https://shop.invalid/portal'},{site:'reports',url:'https://shop.invalid/reports'},{site:'support',url:'https://support.invalid/me'}];
for(const mode of ['node','d1','existing'])test(mode+' · two origins, independent areas, leases, strict results and revocation',async t=>{
  const storage=new DatabaseSync(':memory:');
  storage.exec(readFileSync(new URL('../src/bridge-d1.sql',import.meta.url),'utf8'));
  t.after(()=>storage.close());
  const db={prepare:text=>({bind:(...params)=>({first:async()=>storage.prepare(text).get(...params),run:async()=>storage.prepare(text).run(...params)})})};
  let rights=true;
  const setup={db,file:':memory:',resource:'https://identity.invalid/api/workspace-apps/v1',workspaceId:'team',appId:'demo',
    endpoint:'https://app.invalid/bridge',extensions:ctx=>{assert.equal(ctx.device,device);return release},allowDevice:()=>rights,allowUser:()=>true,sessionSites};
  const make=mode==='node'?createBridge:mode==='d1'?createSessionBridge:createReelBridge;
  assert.throws(()=>make({...setup,sessionSites:[...sessionSites,sessionSites[0]]}));
  assert.throws(()=>make({...setup,sessionSites:[{site:'unsafe',url:'http://test.invalid/'}]}));
  const bridge=make(setup);
  t.after(()=>bridge.close?.());
  t.mock.method(globalThis,'fetch',async(_,options)=>Response.json({contractVersion:'workspace-apps-v1',workspace:{id:'team'},
    application:{appId:'demo'},principal:{id:new Headers(options.headers).get('authorization'),type:'workspace_user'}}));
  const {device,secret,origins,outputs}=await bridge.enroll('alice');
  if(mode==='d1'){
    assert.deepEqual(origins,['https://shop.invalid','https://support.invalid']);
    assert.deepEqual(outputs,['session']);
    await assert.rejects(bridge.submit('alice',device,{url:'https://www.instagram.com/reel/abcde/',requestId:'reel-00000'}));
  }
  if(mode==='existing')assert.deepEqual(outputs,['reel']);
  const call=async body=>bridge.handle(new Request(setup.endpoint,{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({device,...body})}));
  const release=signBridgeExtension({...setup,title:'Reports',revision:1,expires:Date.now()+60000,
    permissions:{origins:origins??['https://shop.invalid','https://support.invalid'],outputs:outputs??['session'],share:false,allowPost:false}},generateKeyPairSync('ed25519').privateKey);
  const updates=installed=>call({op:'extensions',installed});
  rights=false;assert.equal((await updates(null)).status,403);rights=true;
  assert.equal((await updates('invalid')).status,403);
  for(const installed of [null,'f'.repeat(64)])assert.deepEqual(await (await updates(installed)).json(),{extension:release.packet});
  assert.deepEqual(await (await updates(release.digest)).json(),{extension:null,accepted:release.digest});
  const input={requestId:'check-0001',site:'reports'};
  const submit=(options={},user='alice')=>bridge.submitSession(user,device,{...input,...options});
  await assert.rejects(submit({},'bob'));
  for(const opt of [{url:sessionSites[0].url},{site:'other'},{selector:'body'},{script:'return true'}])await assert.rejects(submit(opt));
  const id=await submit();assert.equal(await submit(),id);await assert.rejects(submit({site:'orders'}));
  rights=false;assert.equal((await call({op:'claim'})).status,403);rights=true;
  const {job}=await (await call({op:'claim'})).json();
  assert.equal(job.id,id);assert.equal(job.output,'session');assert.equal(job.url,sessionSites[1].url);assert(job.expires<=Date.now()+120000);
  assert.deepEqual(job.args,{site:'reports'});
  assert.equal((await (await call({op:'claim'})).json()).job,null);
  const post=data=>call({op:'result',id,lease:job.lease,result:{output:'session',status:'ok',data}});
  const data={site:'reports',state:'signed_in',observed:new Date().toISOString()};
  for(const other of [{...data,site:'orders'},{...data,state:'yes'},{...data,observed:'stale'},{...data,profile:'forbidden'}])
    assert.equal((await post(other)).status,403);
  assert.equal((await post(data)).status,200);assert.equal((await post(data)).status,200);
  assert.equal((await post({...data,state:'signed_out'})).status,403);
  const response=await bridge.status('alice',device,id);
  assert.equal(sessionState(response,'reports'),'signed_in');
  assert.equal(sessionState(response,'orders'),'unknown');
  assert.equal(sessionState(response,'reports',Date.now()+130000),'unknown');
  await assert.rejects(bridge.status('bob',device,id));
  for(const site of ['orders','support']){
    const next=await submit({requestId:'test-000-'+site,site});
    const {job:pending}=await (await call({op:'claim'})).json();
    assert.equal(pending.url,sessionSites.find(item=>item.site===site).url);
    const reason=site==='orders'?'verification_required':'permission_required';
    assert.equal((await call({op:'result',id:next,lease:pending.lease,result:{status:'needs_input',reason}})).status,200);
    assert.equal(sessionState(await bridge.status('alice',device,next),site),reason);
  }
  await bridge.revoke('alice',device);
  await assert.rejects(submit({requestId:'after-001'}));
  assert.equal((await call({op:'claim'})).status,403);
});
