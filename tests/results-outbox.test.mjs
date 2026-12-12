import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createInstallationResultsReporter,receiptProofDigest,serializeReceiptProof} from '../src/results.js';
const config={resource:'https://example.invalid/api/connected-apps/v1',sourceId:'source',environment:'beta',tokenProvider:async()=>{throw Error('must not acquire');},store:{async putIfAbsent(r){return r;},async list(){return [];},async compareAndSet(){return false;}}};
const work={kind:'work_completion',eventId:'event',occurredAt:'2026-12-12T00:00:00Z',work:{producerId:'producer',workId:'job',revision:1},contributors:[{actorId:'actor',role:'processor'}],comparison:{manualMinutes:1,reviewMinutes:0,hourlyRateEur:1},proof:{type:'document',documentDigest:'a'.repeat(64),workflowId:'workflow',processedReceipt:'b'.repeat(64),assignedReceipt:'c'.repeat(64),filedReceipt:'d'.repeat(64)}};
test('strict document and public development proof shapes; no private fields or inferred attestations',async()=>{
 const r=createInstallationResultsReporter(config);await r.enqueue([work]);
 await assert.rejects(r.enqueue([{...work,token:'not-allowed'}]));await assert.rejects(r.enqueue([{...work,proof:{...work.proof,amount:1}}]));
 const attestation={version:1,workspaceId:'workspace',environment:'beta',repository:'sample/repo',workItemId:'commit:'+ 'a'.repeat(40),artifact:'deployment',reference:'a'.repeat(40),kind:'fix',verification:'independent_retest_passed',occurredAt:work.occurredAt,title:'Sample fix',metric:'Sample metric',evidence:'https://example.invalid/proof',manualMinutes:1,reviewMinutes:0,hourlyRateEur:1,signature:'x'.repeat(86)};
 // Shape-only public fixture, deliberately not a valid signature or real release proof.
 const development={...work,proof:{type:'development',repository:'sample/repo',workItemId:attestation.workItemId,jobId:'job',threadId:'thread',releaseRevision:attestation.reference,completionReceipt:'a'.repeat(64),releaseReceipt:await receiptProofDigest(attestation),outcome:'fix',attestation}};
 await r.enqueue([development]);await assert.rejects(r.enqueue([{...development,proof:{...development.proof,workItemId:'bad/id'}}]));
 await assert.rejects(r.enqueue(Array.from({length:101},(_,i)=>({...work,eventId:'e'+i}))));
 await assert.rejects(r.enqueue([work,work]));
 await assert.rejects(r.enqueue(Array.from({length:100},(_,i)=>({...development,eventId:'e'+i,proof:{...development.proof,attestation:{...attestation,title:'ü'.repeat(150)}}}))))
});
test('receipt-proof-v1 sorts UTF-16 keys, preserves arrays and Unicode and omits undefined',async()=>{
 assert.equal(serializeReceiptProof({z:undefined,b:[2,1],a:'ü'}),'{"a":"ü","b":[2,1]}');
 assert.equal(await receiptProofDigest({b:2,a:1}),await receiptProofDigest({a:1,b:2}));
 assert.notEqual(await receiptProofDigest([1,2]),await receiptProofDigest([2,1]));assert.throws(()=>serializeReceiptProof(undefined));
});
