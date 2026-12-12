/** Server-only, opt-in delivery of allowlisted workspace result metadata. */
const id=/^[A-Za-z0-9_-]{1,160}$/u;
const validId=value=>typeof value==='string' && id.test(value);
const metricKeys=['inputTokens','outputTokens','cachedInputTokens','cacheWriteTokens','estimatedCostUsdMicros'];
function validEntry(entry) {
  if (!entry || typeof entry!=='object' || Array.isArray(entry) || !validId(entry.eventId)
    || typeof entry.occurredAt!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/u.test(entry.occurredAt)) return false;
  let fields;
  if (entry.kind==='usage') {
    fields=['kind','eventId','occurredAt','provider','requestId','agentKind',...metricKeys];
    if(!validId(entry.provider) || !validId(entry.requestId) || (entry.agentKind!==undefined && (typeof entry.agentKind!=='string'||!['root','subagent','unknown'].includes(entry.agentKind))) || metricKeys.some(k=>entry[k]!==undefined && (!Number.isSafeInteger(entry[k]) || entry[k]<0))) return false;
  } else if(entry.kind==='outcome') {
    fields=['kind','eventId','occurredAt','outcomeType','outcomeId'];
    if(!validId(entry.outcomeType) || !validId(entry.outcomeId))return false;
  } else if(entry.kind==='reference') {
    fields=['kind','eventId','occurredAt','operationRef','workId'];
    if(typeof entry.operationRef!=='string' || !/^[a-f0-9]{64}$/u.test(entry.operationRef) || typeof entry.workId!=='string' || !/^external_[a-f0-9]{64}$/u.test(entry.workId))return false;
  } else return false;
  return Object.keys(entry).every(key=>fields.includes(key));
}
async function safeResponse(response, expectedCount) {
  if (!(response instanceof Response)) throw new TypeError('Invalid provider response');
  if (response.status>=300 && response.status<400) {await response.body?.cancel();return new Response(null,{status:502,headers:{'cache-control':'no-store'}});}
  if (response.status!==200) {
    await response.body?.cancel();
    const status=[400,401,403,409,413,429,500,502,503].includes(response.status)?response.status:502;
    return new Response(JSON.stringify({error:status===409?'reference_pending':'reporting_unavailable'}),{status,headers:{'content-type':'application/json','cache-control':'no-store'}});
  }
  const reader=response.body?.getReader();if(!reader)return new Response(null,{status:502});
  const chunks=[];let size=0;
  for(;;) {const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536){await reader.cancel();return new Response(null,{status:502});}chunks.push(part.value);}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let data;try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return new Response(null,{status:502});}
  if(data?.version!==1 || !Array.isArray(data.entries) || data.entries.length!==expectedCount || data.entries.some(entry=>!entry || typeof entry!=='object' || !['accepted','replayed','invalid','conflict'].includes(entry.status) || (entry.receipt!==undefined && (typeof entry.receipt!=='string'||!/^[a-f0-9]{64}$/u.test(entry.receipt)))))return new Response(null,{status:502});
  return Response.json({version:1,entries:data.entries.map(entry=>({status:entry.status,...(entry.receipt?{receipt:entry.receipt}:{})}))},{headers:{'cache-control':'no-store'}});
}
export function createResultsReporter({auth,resource,sourceId,fetch:fetcher=globalThis.fetch,allowLocalhost=false}) {
  if(typeof window!=='undefined' || !auth || typeof auth.withAccessToken!=='function' || typeof fetcher!=='function' || !validId(sourceId))throw new TypeError('Invalid server reporting configuration');
  let url;try{url=new URL(resource);}catch{throw new TypeError('Invalid reporting resource');}
  const local=allowLocalhost && url.protocol==='http:' && url.hostname==='localhost';
  if((!local && url.protocol!=='https:') || url.username || url.password || url.search || url.hash || url.pathname!=='/api/workspace-apps/v1')throw new TypeError('Invalid reporting resource');
  const endpoint=url.href+'/results/import';
  return Object.freeze({
    /** Retry the identical event IDs and fields after timeouts or a pending reference. */
    async submit(request,entries) {
      if(!Array.isArray(entries) || !entries.length || entries.length>100 || !entries.every(validEntry))throw new TypeError('Invalid reporting entries');
      const body=JSON.stringify({version:1,sourceId,entries});
      if(new TextEncoder().encode(body).byteLength>65536)throw new TypeError('Reporting request is too large');
      return auth.withAccessToken(request,async(token,signal)=>{
        const response=await fetcher(endpoint,{method:'POST',redirect:'manual',signal,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','accept':'application/json'},body});
        return safeResponse(response,entries.length);
      });
    },
  });
}

// Installation reporting is additive; the personal-auth reporter above is unchanged.
const utf8 = new TextEncoder();
const sha256 = async value => Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', utf8.encode(value))), b => b.toString(16).padStart(2, '0')).join('');
/** receipt-proof-v1 only; never use this to change event/claim/signature formats. */
export function serializeReceiptProof(value) {
  const wire = JSON.stringify(value);
  if (wire === undefined) throw new TypeError('Missing receipt proof');
  const emit = v => Array.isArray(v) ? '[' + v.map(emit).join(',') + ']' : v && typeof v === 'object'
    ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + emit(v[k])).join(',') + '}' : JSON.stringify(v);
  return emit(JSON.parse(wire));
}
export const receiptProofDigest = value => sha256(serializeReceiptProof(value));
// Public Core v1 field definitions; workItemId follows the bound README clarification.
const installationSchemas = {"ReportingUsage":{"type":"object","additionalProperties":false,"required":["kind","eventId","occurredAt","provider","requestId"],"properties":{"kind":{"type":"string","enum":["usage"]},"eventId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"occurredAt":{"type":"string","format":"date-time"},"provider":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"requestId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"agentKind":{"type":"string","enum":["root","subagent","unknown"]},"inputTokens":{"type":"integer","minimum":0,"maximum":9007199254740991},"outputTokens":{"type":"integer","minimum":0,"maximum":9007199254740991},"cachedInputTokens":{"type":"integer","minimum":0,"maximum":9007199254740991},"cacheWriteTokens":{"type":"integer","minimum":0,"maximum":9007199254740991},"estimatedCostUsdMicros":{"type":"integer","minimum":0,"maximum":9007199254740991}}},"ReportingDevelopmentAttestation":{"type":"object","additionalProperties":false,"required":["version","workspaceId","environment","repository","workItemId","artifact","reference","kind","verification","occurredAt","title","metric","evidence","manualMinutes","reviewMinutes","hourlyRateEur","signature"],"properties":{"version":{"type":"integer","enum":[1]},"workspaceId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"environment":{"type":"string","enum":["local","dev","beta","prod"]},"repository":{"type":"string","maxLength":140},"workItemId":{"type":"string","maxLength":160},"artifact":{"type":"string","enum":["deployment"]},"reference":{"type":"string","pattern":"^[a-f0-9]{40}$"},"kind":{"type":"string","enum":["feature","fix"]},"verification":{"type":"string","enum":["delivery_accepted","independent_retest_passed"]},"occurredAt":{"type":"string","format":"date-time"},"title":{"type":"string","minLength":4,"maxLength":160},"metric":{"type":"string","minLength":4,"maxLength":180},"evidence":{"type":"string","format":"uri","maxLength":480},"manualMinutes":{"type":"integer","minimum":1,"maximum":12000},"reviewMinutes":{"type":"integer","minimum":0,"maximum":12000},"hourlyRateEur":{"type":"integer","minimum":0,"maximum":10000},"signature":{"type":"string","pattern":"^[A-Za-z0-9_-]{86}$"}}},"ReportingWorkCompletion":{"type":"object","additionalProperties":false,"required":["kind","eventId","occurredAt","work","contributors","comparison","proof"],"properties":{"kind":{"type":"string","enum":["work_completion"]},"eventId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"occurredAt":{"type":"string","format":"date-time"},"work":{"type":"object","additionalProperties":false,"required":["producerId","workId","revision"],"properties":{"producerId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"workId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"revision":{"type":"integer","minimum":1,"maximum":1000000}}},"contributors":{"type":"array","minItems":1,"maxItems":30,"items":{"type":"object","additionalProperties":false,"required":["actorId","role"],"properties":{"actorId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"role":{"type":"string","enum":["coordinator","developer","processor"]}}}},"comparison":{"type":"object","additionalProperties":false,"required":["manualMinutes","reviewMinutes","hourlyRateEur"],"properties":{"manualMinutes":{"type":"integer","minimum":1,"maximum":12000},"reviewMinutes":{"type":"integer","minimum":0,"maximum":12000},"hourlyRateEur":{"type":"integer","minimum":0,"maximum":10000}}},"proof":{"oneOf":[{"type":"object","additionalProperties":false,"required":["type","documentDigest","workflowId","processedReceipt","assignedReceipt","filedReceipt"],"properties":{"type":{"type":"string","enum":["document"]},"documentDigest":{"type":"string","pattern":"^[a-f0-9]{64}$"},"workflowId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"processedReceipt":{"type":"string","pattern":"^[a-f0-9]{64}$"},"assignedReceipt":{"type":"string","pattern":"^[a-f0-9]{64}$"},"filedReceipt":{"type":"string","pattern":"^[a-f0-9]{64}$"}}},{"type":"object","additionalProperties":false,"required":["type","repository","workItemId","jobId","threadId","releaseRevision","completionReceipt","releaseReceipt","outcome","attestation"],"properties":{"type":{"type":"string","enum":["development"]},"repository":{"type":"string","maxLength":140},"workItemId":{"type":"string","pattern":"^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$"},"jobId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"threadId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"releaseRevision":{"type":"string","pattern":"^([a-f0-9]{40}|[a-f0-9]{64})$"},"completionReceipt":{"type":"string","pattern":"^[a-f0-9]{64}$"},"releaseReceipt":{"type":"string","pattern":"^[a-f0-9]{64}$"},"outcome":{"type":"string","enum":["feature","fix"]},"attestation":{"$ref":"#/components/schemas/ReportingDevelopmentAttestation"}}}]}}},"ResultsReportingBatch":{"type":"object","additionalProperties":false,"required":["version","sourceId","environment","entries"],"properties":{"version":{"type":"integer","enum":[1]},"sourceId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"environment":{"type":"string","enum":["local","dev","beta","prod"]},"entries":{"type":"array","minItems":1,"maxItems":100,"items":{"oneOf":[{"$ref":"#/components/schemas/ReportingWorkCompletion"},{"$ref":"#/components/schemas/ReportingUsage"}]}}}},"ResultsReportingAck":{"type":"object","additionalProperties":false,"required":["version","entries"],"properties":{"version":{"type":"integer","enum":[1]},"entries":{"type":"array","maxItems":100,"items":{"type":"object","additionalProperties":false,"required":["eventId","status"],"properties":{"eventId":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"},"status":{"type":"string","enum":["accepted","replayed","conflict","invalid"]},"receipt":{"type":"string","pattern":"^[A-Za-z0-9_-]{1,160}$"}}}}}}};
function matches(value, schema) {
  if (schema.$ref) return matches(value, installationSchemas[schema.$ref.split('/').pop()]);
  if (schema.oneOf) return schema.oneOf.filter(s => matches(value, s)).length === 1;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (schema.required || []).every(k => Object.hasOwn(value, k))
    && Object.keys(value).every(k => Object.hasOwn(schema.properties, k) && matches(value[k], schema.properties[k]));
  if (schema.type === 'array') return Array.isArray(value) && value.length >= (schema.minItems || 0)
    && value.length <= (schema.maxItems ?? Infinity) && value.every(v => matches(v, schema.items));
  if (schema.type === 'integer') return Number.isSafeInteger(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  if (schema.type === 'string') return typeof value === 'string' && value.length >= (schema.minLength || 0)
    && value.length <= (schema.maxLength ?? Infinity) && (!schema.pattern || new RegExp(schema.pattern, 'u').test(value))
    && (schema.format !== 'date-time' || (/^\d{4}-\d\d-\d\dT/u.test(value) && Number.isFinite(Date.parse(value))))
    && (schema.format !== 'uri' || /^https?:\/\//u.test(value));
  return true;
}
async function readInstallationAck(response) {
  if (response.status !== 200) { await response.body?.cancel(); return null; }
  const reader = response.body?.getReader(); if (!reader) return null;
  let size = 0; const chunks = [];
  try {
    for (;;) { const p = await reader.read(); if (p.done) break; size += p.value.byteLength;
      if (size > 65536) { await reader.cancel(); return null; } chunks.push(p.value); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
    return matches(data, installationSchemas.ResultsReportingAck) ? data : null;
  } catch { return null; }
}
/** Server-only installation transport with caller-owned atomic durable storage. */
export function createInstallationResultsReporter({resource, sourceId, environment, tokenProvider, store, fetch:fetcher = globalThis.fetch, allowLocalhost = false}) {
  if (typeof window !== 'undefined' || !validId(sourceId) || !['local','dev','beta','prod'].includes(environment)
    || typeof tokenProvider !== 'function' || typeof fetcher !== 'function'
    || !['putIfAbsent','list','compareAndSet'].every(k => typeof store?.[k] === 'function')) throw new TypeError('Invalid installation reporter configuration');
  const url = new URL(resource);
  if ((url.protocol !== 'https:' && !(allowLocalhost && url.protocol === 'http:' && url.hostname === 'localhost'))
    || url.username || url.password || url.search || url.hash || url.pathname !== '/api/connected-apps/v1') throw new TypeError('Invalid installation resource');
  const endpoint = url.href + '/results/import';
  const scope = JSON.stringify([url.href, sourceId, environment]);
  const batch = entries => ({version:1, sourceId, environment, entries});
  return Object.freeze({
    async enqueue(entries) {
      const value = batch(entries);
      if (!matches(value, installationSchemas.ResultsReportingBatch) || new Set(entries.map(e => e.eventId)).size !== entries.length
        || utf8.encode(JSON.stringify(value)).length > 65536) throw new TypeError('Invalid installation batch');
      const rows = await Promise.all(entries.map(async entry => {
        const body = JSON.stringify(batch([entry]));
        return {key:await sha256(JSON.stringify([scope, entry.eventId])), scope, eventId:entry.eventId, body,
          digest:await sha256(body), version:1, state:'pending', leaseUntil:0};
      }));
      for (const row of rows) {
        const existing = await store.putIfAbsent(row);
        if (existing.digest !== row.digest || existing.body !== row.body || existing.scope !== scope) throw new Error('Result event payload conflict');
      }
      return rows.map(r => r.key);
    },
    async flush(limit = 25) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TypeError('Invalid flush limit');
      const claimed = []; const entries = []; const now = Date.now();
      const candidates = await store.list(scope, limit);
      if (!Array.isArray(candidates) || candidates.length > limit) throw new TypeError('Invalid outbox page');
      for (const row of candidates) {
        if (row.scope !== scope || !['pending','sending'].includes(row.state) || row.leaseUntil > now) continue;
        if (!Number.isSafeInteger(row.version) || row.version < 1 || !Number.isFinite(row.leaseUntil)) throw new Error('Corrupt outbox version');
        let parsed; try { parsed = JSON.parse(row.body); } catch { throw new Error('Corrupt outbox row'); }
        if (!matches(parsed, installationSchemas.ResultsReportingBatch) || parsed.entries.length !== 1
          || parsed.sourceId !== sourceId || parsed.environment !== environment || parsed.entries[0].eventId !== row.eventId
          || row.key !== await sha256(JSON.stringify([scope, row.eventId])) || row.digest !== await sha256(row.body)) throw new Error('Corrupt outbox row');
        const nextEntries = [...entries, parsed.entries[0]];
        if (utf8.encode(JSON.stringify(batch(nextEntries))).length > 65536) break;
        const leased = {...row, version:row.version + 1, state:'sending', leaseUntil:now + 60000};
        if (await store.compareAndSet(row.key, row.version, leased)) { claimed.push(leased); entries.push(parsed.entries[0]); }
      }
      if (!claimed.length) return {attempted:0, delivered:0, quarantined:0};
      let ack = null, denied = false;
      try {
        const token = await tokenProvider();
        if (typeof token !== 'string' || !token || /[\r\n]/u.test(token)) throw new TypeError('Unavailable installation credential');
        const response = await fetcher(endpoint, {method:'POST', redirect:'manual', signal:AbortSignal.timeout(30000),
          headers:{authorization:`Bearer ${token}`, 'content-type':'application/json', accept:'application/json'}, body:JSON.stringify(batch(entries))});
        denied = response.status === 401 || response.status === 403;
        ack = await readInstallationAck(response);
      } catch { /* Unknown delivery: keep original payload and identity. */ }
      if (ack && (new Set(ack.entries.map(e => e.eventId)).size !== ack.entries.length
        || ack.entries.some(e => !entries.some(sent => sent.eventId === e.eventId)))) ack = null;
      let delivered = 0, quarantined = 0;
      for (const row of claimed) {
        const receipt = ack?.entries.find(e => e.eventId === row.eventId);
        const accepted = receipt && ['accepted','replayed'].includes(receipt.status) && validId(receipt.receipt);
        const rejected = denied || (receipt && ['invalid','conflict'].includes(receipt.status));
        const state = accepted ? 'delivered' : rejected ? 'quarantined' : 'pending';
        const next = {...row, version:row.version + 1, state, leaseUntil:0,
          ...(accepted ? {receipt:receipt.receipt} : {}), ...(rejected ? {reason:denied ? 'authority_denied' : receipt.status} : {})};
        if (await store.compareAndSet(row.key, row.version, next)) { if (accepted) delivered++; if (rejected) quarantined++; }
      }
      return {attempted:claimed.length, delivered, quarantined};
    },
  });
}
