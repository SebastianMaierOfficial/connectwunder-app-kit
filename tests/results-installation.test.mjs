import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {setDefaultResultOrder} from 'node:dns';
import {randomUUID} from 'node:crypto';
import {createInstallationResultsReporter} from '../src/results.js';
setDefaultResultOrder('ipv4first');
const entry = eventId => ({kind:'usage',eventId,occurredAt:'2026-12-12T00:00:00Z',provider:'sample',requestId:eventId,inputTokens:1});
function storage(serialized='[]') {
 const rows=new Map(JSON.parse(serialized));
 return {rows, async putIfAbsent(row){if(!rows.has(row.key))rows.set(row.key,structuredClone(row));return structuredClone(rows.get(row.key));},
 async list(scope,limit){return [...rows.values()].filter(r=>r.scope===scope && ['pending','sending'].includes(r.state)).slice(0,limit).map(r=>structuredClone(r));},
 async compareAndSet(key,version,next){if(rows.get(key)?.version!==version)return false;rows.set(key,structuredClone(next));return true;}};
}
test('native installation HTTP: lost ACK, restart, exact replay, rejection, missing/conflicting ACKs, renewal and revocation',async()=>{
 let mode='lost',calls=0;const bodies=[],headers=[],ledger=new Map();let trapHits=0;
 const trap=createServer((_q,r)=>{trapHits++;r.end();});await new Promise(r=>trap.listen(0,'127.0.0.1',r));
 const server=createServer(async(q,r)=>{
  calls++;headers.push(q.headers.authorization);assert.equal(q.url,'/api/connected-apps/v1/results/import');
  let body='';for await(const chunk of q)body+=chunk;bodies.push(body);const batch=JSON.parse(body);
  for (const item of batch.entries) { const old=ledger.get(item.eventId); if(old)assert.equal(old,JSON.stringify(item)); else ledger.set(item.eventId,JSON.stringify(item)); }
  if(mode==='lost'){q.socket.destroy();return;}
  if(mode==='revoked'){r.writeHead(403);r.end();return;}
  if(mode==='redirect'){r.writeHead(307,{location:`http://localhost:${trap.address().port}/trap`});r.end();return;}
  const entries=mode==='missing'?[]:batch.entries.map(e=>({eventId:mode==='foreign'?'unrequested_event':e.eventId,status:mode==='invalid'?'invalid':mode==='conflict'?'conflict':mode==='accepted'?'accepted':'replayed',...(['invalid','conflict','no_receipt'].includes(mode)?{}:{receipt:'receipt_1'})}));
  r.setHeader('content-type','application/json');r.end(JSON.stringify({version:1,entries}));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const minted=[];const config={resource:`http://localhost:${server.address().port}/api/connected-apps/v1`,sourceId:'source',environment:'local',allowLocalhost:true,tokenProvider:async()=>{const t=randomUUID();minted.push(t);return t;}};
 try {
  let store=storage(),reporter=createInstallationResultsReporter({...config,store});
  await reporter.enqueue([entry('first')]);assert.equal((await reporter.flush()).delivered,0);
  const saved=JSON.stringify([...store.rows]);assert.ok(minted.every(t=>!saved.includes(t)));
  store=storage(saved);reporter=createInstallationResultsReporter({...config,store});mode='replayed';assert.equal((await reporter.flush()).delivered,1);assert.equal(bodies[0],bodies[1]);assert.notEqual(headers[0],headers[1]);
  await assert.rejects(reporter.enqueue([{...entry('first'),inputTokens:2}]),/conflict/);
  for(const m of ['accepted','invalid','conflict','no_receipt','missing','foreign','redirect','revoked']) {
   mode=m;store=storage();reporter=createInstallationResultsReporter({...config,store});await reporter.enqueue([entry(m)]);
   const result=await reporter.flush();assert.equal(result.delivered,m==='accepted'?1:0);assert.equal(result.quarantined,['invalid','conflict','revoked'].includes(m)?1:0);
   assert.ok(minted.every(t=>!JSON.stringify([...store.rows]).includes(t)));
   if(m==='revoked'){const before=calls;await reporter.flush();assert.equal(calls,before);}
  }
  assert.equal(trapHits,0);
 } finally {server.closeAllConnections();trap.closeAllConnections();await Promise.all([new Promise(r=>server.close(r)),new Promise(r=>trap.close(r))]);}
});
test('stale ACK cannot retire a newer lease and concurrent flush owns one lease',async()=>{
 const store=storage();let release,calls=0;
 const reporter=createInstallationResultsReporter({resource:'https://example.invalid/api/connected-apps/v1',sourceId:'source',environment:'local',store,tokenProvider:async()=>randomUUID(),fetch:async()=>{calls++;await new Promise(r=>{release=r;});return Response.json({version:1,entries:[{eventId:'event',status:'accepted',receipt:'receipt'}]});}});
 await reporter.enqueue([entry('event')]);const pending=reporter.flush();while(!release)await new Promise(r=>setImmediate(r));assert.equal((await reporter.flush()).attempted,0);
 const row=[...store.rows.values()][0];store.rows.set(row.key,{...row,version:row.version+1});release();assert.equal((await pending).delivered,0);assert.equal(calls,1);
});

test('installation schema rejects unknown own constructor and __proto__ fields before durable storage',async()=>{
 const store=storage();let calls=0;
 const reporter=createInstallationResultsReporter({resource:'https://example.invalid/api/connected-apps/v1',sourceId:'source',environment:'local',store,tokenProvider:async()=>{throw Error('no token expected');},fetch:async()=>{calls++;throw Error('no request expected');}});
 for(const key of ['constructor','__proto__']){
  const item=entry('unknown_'+key.replaceAll('_','x'));
  Object.defineProperty(item,key,{value:'must_not_be_stored',enumerable:true});
  assert.equal(Object.hasOwn(item,key),true);
  await assert.rejects(reporter.enqueue([item]),/Invalid installation batch/);
  assert.equal(store.rows.size,0);
 }
 assert.equal(calls,0);
});
