import {offerExtension} from './bridge-extension.mjs';
import {sessionRegistry,checkSessionResult,profileBinding} from './bridge-session.mjs';
// Node 22.13+ server adapter. One durable database per app deployment.
// Only the machine endpoint is public. Call the other methods inside your BFF.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
const hash = value => createHash('sha256').update(value).digest('hex');
const maxBytes = 8_000_000;
function requireThat(ok) { if (!ok) throw new Error('bridge_denied'); }
function secure(value) {
  const url = new URL(value);
  requireThat(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash);
  return url.href;
}
export function createBridge({ file, resource, endpoint, workspaceId, appId, allowUser, allowDevice, extensions, planner, sessionSites = [], approvedSkills = [], chooseSkill, actionPlanner }) {
  const sessions=sessionRegistry(sessionSites);
  const base = secure(resource);
  requireThat(new URL(base).pathname === '/api/workspace-apps/v1' && workspaceId && appId && typeof allowUser === 'function' && typeof allowDevice === 'function');
  endpoint = secure(endpoint);
  const approved = new Map(approvedSkills.map(({id,url})=>{
    requireThat(typeof id==='string' && /^[a-f0-9]{64}$/.test(id));
    return [id,secure(url)];
  }));
  // Copy server-owned descriptors. Only explicitly opted-in, read-only skills are selectable.
  const catalog=approvedSkills.filter(x=>x.agentReadOnly===true).map(({id,description,parameters})=>{
    requireThat(typeof description==='string'&&description.trim()&&description.length<=250&&
      Array.isArray(parameters)&&parameters.length<=20&&parameters.every(k=>typeof k==='string'&&/^[a-z][a-z0-9_]{0,39}$/.test(k)));
    return {id,description,parameters:[...parameters].sort()};
  });
  requireThat(approved.size===approvedSkills.length&&catalog.length<=32);
  const interactive=new Map(approvedSkills.filter(s=>s.actions!==undefined).map(s=>{
    requireThat(Array.isArray(s.actions)&&s.actions.length>0&&s.actions.length<=40);
    const controls=new Map(s.actions.map(({type,label})=>{
      requireThat(['fill','select','click','hover','press','evaluate','extract','read'].includes(type)&&
        typeof label==='string'&&label.trim()&&label.length<=130);
      return [label,type];
    }));
    requireThat(controls.size===s.actions.length);
    return [s.id,controls];
  }));
  const catalogKey=hash(JSON.stringify(catalog.map(s=>[s,approved.get(s.id)])));
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, owner TEXT, keyhash TEXT, active INTEGER);
    CREATE TABLE IF NOT EXISTS selections (device TEXT, request TEXT, digest TEXT, intent TEXT, skill TEXT, job TEXT, PRIMARY KEY(device, request));
    CREATE TABLE IF NOT EXISTS learned (device TEXT, intent TEXT, skill TEXT, PRIMARY KEY(device,intent));
    CREATE TABLE IF NOT EXISTS turns (job TEXT, turn INTEGER, PRIMARY KEY(job,turn));
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, device TEXT, dedupe TEXT, digest TEXT, payload TEXT, state TEXT,
      expires INTEGER, lease TEXT, result TEXT, UNIQUE(device,dedupe));`);
  const query = sql => db.prepare(sql);
  function atomic(work) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = work(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  async function identity(token) {
    requireThat(typeof token === 'string' && token.length > 0);
    const response = await fetch(base + '/identity', { headers: { Authorization: 'Bearer ' + token },
      redirect: 'manual', cache:'no-store', signal:AbortSignal.timeout(8000) });
    requireThat(response.status === 200);
    const obj = await response.json();
    requireThat(obj.contractVersion === 'workspace-apps-v1' && obj.application?.appId === appId &&
      obj.workspace?.id === workspaceId && obj.principal?.type === 'workspace_user' && obj.principal.id &&
      await allowUser(obj.principal.id) === true);
    return hash(JSON.stringify([base, workspaceId, appId, obj.principal.id]));
  }
  async function own(token, device) {
    const owner = await identity(token);
    requireThat(query('SELECT 1 FROM devices WHERE id=? AND owner=? AND active=1').get(device, owner));
  }
  async function devicePermission(body,key) {
    const {device,op}=body;
    requireThat(['claim','check','result','plan','extensions'].includes(op)&&
      query('SELECT 1 FROM devices WHERE id=? AND keyhash=? AND active=1').get(device,hash(key)));
    requireThat(await allowDevice({device,workspaceId,appId,op})===true);
  }
  function exchange(body,key,profiles=false) {
    const { device, op, id, lease } = body;
    requireThat(query('SELECT 1 FROM devices WHERE id=? AND keyhash=? AND active=1').get(device,hash(key)));
    const now = Date.now();
    if (op === 'claim') {
      const job = query("SELECT * FROM jobs WHERE device=? AND state='queued' AND expires>? AND (? OR json_extract(payload,'$.browserProfileId') IS NULL) ORDER BY rowid LIMIT 1").get(device,now,profiles?1:0);
      if (!job) return {job:null};
      const ticket = randomUUID();
      query("UPDATE jobs SET state='running',lease=? WHERE id=?").run(ticket,job.id);
      const stored=JSON.parse(job.payload);
      return {job:{id:job.id,lease:ticket,expires:job.expires,...(stored.profileJob||stored),...profileBinding(stored.browserProfileId)}};
    }
    const row = query('SELECT * FROM jobs WHERE device=? AND id=? AND lease=?').get(device,id,lease);
    requireThat(row && row.expires > now);
    const stored=JSON.parse(row.payload);
    requireThat(stored.browserProfileId===body.browserProfileId);
    const job=stored.profileJob||stored;
    if (op === 'check') { requireThat(row.state === 'running'); return {active:true}; }
    if (op === 'plan') {
      requireThat(row.state === 'running');
      const {items,turn,mode,history} = body.observation;
      const {task,output,args,url} = job;
      if(mode==='actions'){
        const controls=interactive.get(args?.skill);
        requireThat(output==='skill'&&controls&&approved.get(args.skill)===url&&typeof actionPlanner==='function'&&
          Number.isInteger(turn)&&turn>=0&&turn<controls.size&&Array.isArray(items)&&items.length>0&&
          Array.isArray(history)&&history.length===turn&&history.every(s=>controls.has(s))&&
          items.length+history.length<=controls.size);
        const choices=items.map(({kind,label})=>{
          requireThat(controls.has(label)&&controls.get(label)===kind);
          return {kind,label};
        });
        requireThat(new Set([...history,...choices.map(c=>c.label)]).size===turn+choices.length);
        query('INSERT INTO turns VALUES(?,?)').run(id,turn);
        return {planning:{task,items:choices,turn,id,workspaceId,appId,history,mode}};
      }
      requireThat(typeof planner==='function' && output === 'read' && Number.isInteger(turn) && turn >= 0 && turn < 10 &&
        Array.isArray(items) && items.length > 0 && items.length <= 100);
      const safeItems = items.map(({kind,label}) => {
        requireThat(/^(A|H[123]|P|TD|TIME|OUTPUT|DIV|SPAN)$/.test(kind) && typeof label === 'string' && label.length <= 170);
        return {kind,label};
      });
      query('INSERT INTO turns VALUES(?,?)').run(id,turn);
      return {planning:{task,items:safeItems,turn,id,workspaceId,appId}};
    }
    requireThat(op === 'result');
    const data = JSON.stringify(body.result);
    requireThat(data && Buffer.byteLength(data) < maxBytes && ['ok','needs_input','failed'].includes(body.result.status));
    if (row.state === 'finished') requireThat(row.result === data);
    else {
      requireThat(row.state === 'running');
      if(job.output==='session')checkSessionResult(body.result,job.args.site);
      if (job.output === 'skill' && body.result.status === 'ok') {
        requireThat(body.result.output==='skill' && body.result.data?.skill===job.args.skill &&
          approved.get(job.args.skill)===job.url && body.result.data.value!=null && Buffer.byteLength(data)<70000);
      }
      query("UPDATE jobs SET state='finished',result=?,payload=? WHERE id=?").run(data,JSON.stringify(profileBinding(stored.browserProfileId)),id);
    }
    return {accepted:id, digest:hash(data)};
  }
  function enqueue(device,{requestId,task,url,output,args,browserProfileId}){
      // Older adapters cannot mistake an enveloped job for a default-profile task.
      const binding=profileBinding(browserProfileId);
      const data={task,url:secure(url),output,args};
      const payload=JSON.stringify(browserProfileId?{...binding,profileJob:data}:data);
      requireThat(Buffer.byteLength(payload) <= 8192);
      return atomic(() => {
        const digest = hash(payload);
        const prior = query('SELECT id,digest FROM jobs WHERE device=? AND dedupe=?').get(device,requestId);
        if (prior) { requireThat(prior.digest === digest); return prior.id; }
        const id = randomUUID();
        query("INSERT INTO jobs VALUES(?,?,?,?,?,'queued',?,NULL,NULL)").run(id,device,requestId,digest,payload,Date.now()+(output==='session'?120000:900000));
        return id;
      });
  }
  const bridge={
    async submitSession(token,device,input){
      await own(token,device);
      return enqueue(device,sessions.submit(input));
    },
    async submitTask(token, device, {requestId, task, values={},browserProfileId}) {
      await own(token,device);
      requireThat(typeof task==='string'&&task.trim()&&task.length<=1000&&typeof requestId==='string'&&
        /^[A-Za-z0-9_-]{8,128}$/.test(requestId)&&values&&typeof values==='object'&&!Array.isArray(values));
      const names=Object.keys(values).sort();
      requireThat(names.length<=20&&names.every(k=>typeof values[k]==='string'&&values[k].length<=500));
      const input=Object.fromEntries(names.map(k=>[k,values[k]]));
      const choices=catalog.filter(s=>JSON.stringify(s.parameters)===JSON.stringify(names));
      requireThat(choices.length>0);
      profileBinding(browserProfileId);
      const intent=hash(JSON.stringify(browserProfileId?[catalogKey,task,names,browserProfileId]:[catalogKey,task,names]));
      const digest=hash(JSON.stringify([intent,input]));
      const prior=query('SELECT digest,job FROM selections WHERE device=? AND request=?').get(device,requestId);
      if(prior){requireThat(prior.digest===digest&&prior.job);return prior.job;}
      requireThat(!query('SELECT 1 FROM jobs WHERE device=? AND dedupe=?').get(device,requestId));
      // Reserve before the paid call. An interrupted selection needs review, never automatic replay.
      query('INSERT INTO selections VALUES(?,?,?,?,NULL,NULL)').run(device,requestId,digest,intent);
      const cached=query('SELECT skill FROM learned WHERE device=? AND intent=?').get(device,intent);
      let skill=cached?.skill;
      if(!skill){
        requireThat(typeof chooseSkill==='function');
        const index=await chooseSkill({task,descriptions:choices.map(s=>s.description),requestId,device,workspaceId,appId});
        requireThat(Number.isInteger(index)&&index>=0&&index<choices.length);
        skill=choices[index].id;
      }
      requireThat(choices.some(s=>s.id===skill));
      const id=await bridge.submit(token,device,{requestId,browserProfileId,task,output:'skill',url:approved.get(skill),args:{skill,values:input}});
      query('UPDATE selections SET skill=?,job=? WHERE device=? AND request=?').run(skill,id,device,requestId);
      return id;
    },
    async validateTask(token,device,id,validate) {
      const state=await bridge.status(token,device,id);
      const row=query('SELECT intent,skill FROM selections WHERE device=? AND job=?').get(device,id);
      requireThat(row&&state.state==='finished'&&typeof validate==='function');
      const accepted=state.result.status==='ok'&&state.result.output==='skill'&&state.result.data?.skill===row.skill&&
        await validate(state.result.data.value,row.skill)===true;
      await own(token,device);
      requireThat(query("SELECT 1 FROM jobs WHERE id=? AND device=? AND state='finished' AND expires>?").get(id,device,Date.now()));
      if(accepted)query('INSERT OR REPLACE INTO learned VALUES(?,?,?)').run(device,row.intent,row.skill);
      else query('DELETE FROM learned WHERE device=? AND intent=?').run(device,row.intent);
      return accepted;
    },
    async enroll(token) {
      const owner = await identity(token);
      const device = randomUUID(), secret = randomBytes(32).toString('hex');
      query('INSERT INTO devices VALUES(?,?,?,1)').run(device,owner,hash(secret));
      return { version:1, endpoint, appId, workspaceId, device, secret };
    },
    async submit(token, device, {requestId, task, url, output, args={},browserProfileId}) {
      await own(token,device);
      requireThat(typeof requestId === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(requestId) &&
        typeof task === 'string' && task.trim() && task.length <= 2000 &&
        ['pdf','reel','read','skill'].includes(output));
      if(output==='skill'){
        requireThat(args && approved.get(args.skill)===secure(url) &&
          Object.keys(args).every(k=>['skill','values'].includes(k)) &&
          args.values && typeof args.values==='object' && !Array.isArray(args.values) &&
          Object.entries(args.values).every(([k,v])=>/^[a-z][a-z0-9_]{0,39}$/.test(k)&&typeof v==='string'&&v.length<=500));
      }
      return enqueue(device,{requestId,task,url,output,args,browserProfileId});
    },
    async status(token, device, id) {
      await own(token,device);
      const row = query('SELECT state,expires,result FROM jobs WHERE device=? AND id=?').get(device,id);
      requireThat(row);
      if (row.expires <= Date.now()) return {state:'expired'};
      if (row.state === 'finished') return {state:row.state,result:JSON.parse(row.result)};
      return {state:row.state};
    },
    async revoke(token, device) {
      await own(token,device);
      atomic(() => {
        query('DELETE FROM learned WHERE device=?').run(device);
        query('DELETE FROM selections WHERE device=?').run(device);
        query('UPDATE devices SET active=0 WHERE id=?').run(device);
        query("UPDATE jobs SET state='revoked',payload='{}',result=NULL WHERE device=?").run(device);
      });
    },
    purge() { query("UPDATE jobs SET result=NULL,payload='{}',state='expired' WHERE expires<?").run(Date.now()); },
    close() { db.close(); },
    async handle(request) {
      const headers = {'cache-control':'no-store'};
      try {
        requireThat(request.method === 'POST' && request.url === endpoint && !request.headers.has('origin') &&
          request.headers.get('content-type') === 'application/json');
        const bearer = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') || '');
        requireThat(bearer);
        let size = 0;
        const chunks = [];
        for await (const part of request.body) {
          size += part.byteLength; requireThat(size <= maxBytes); chunks.push(part);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString());
        await devicePermission(body,bearer[1]);
        if(body.op==='extensions'){
          const response=await offerExtension(extensions,{workspaceId,appId,endpoint,device:body.device},body.installed);
          await devicePermission(body,bearer[1]);
          return Response.json(response,{headers});
        }
        const data = atomic(()=>exchange(body,bearer[1],request.headers.get('x-cw-browser-profiles')==='1'));
        if (data.planning) {
          const adaptive=data.planning.mode==='actions';
          let step;
          try{step=await (adaptive?actionPlanner:planner)(data.planning)}
          catch{return Response.json({type:'stop',index:0},{headers})}
          const {type,index}=step;
          requireThat((adaptive?['act','stop']:['read','open','stop']).includes(type) && Number.isInteger(index) && index >= 0 &&
            index < data.planning.items.length);
          await devicePermission(body,bearer[1]);
          exchange({...body,op:'check'},bearer[1]);
          return Response.json({type,index},{headers});
        }
        return Response.json(data,{headers});
      } catch { return Response.json({error:'bridge_denied'},{status:403,headers}); }
    }
  };
  return bridge;
}
