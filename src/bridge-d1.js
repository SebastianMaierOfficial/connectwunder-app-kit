import {offerExtension} from './bridge-extension.mjs';
import {sessionRegistry,checkSessionResult,profileBinding} from './bridge-session.mjs';
// Web APIs only. Apply bridge-d1.sql as a new migration in the hosting app.
const deny = () => { throw new Error('bridge_denied'); };
const check = condition => { if (!condition) deny(); };
const hex = bytes => Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
const hash = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));
function urlOf(text) {
  const url = new URL(text);
  check(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash);
  return url;
}
function reelId(text) {
  const url=urlOf(text);
  const id=/^\/(?:[a-zA-Z0-9._]{1,40}\/)?reel\/([a-zA-Z0-9_-]{5,32})\/?$/.exec(url.pathname)?.[1];
  check(url.origin==='https://www.instagram.com'&&id);
  return id;
}
async function json(request) {
  const reader=request.body.getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0,body='';
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.byteLength;
      if(size>8192){await reader.cancel(); deny();}
      body+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(body+decoder.decode());
  } finally { reader.releaseLock(); }
}
function validated(result, expected) {
  if(result.status==='needs_input'||result.status==='failed'){
    return {status:result.status,reason:['login_required','reel_unavailable','paused','interrupted','profile_unavailable'].includes(result.reason)?result.reason:'review_required'};
  }
  const {data:d}=result;
  check(result.status==='ok'&&result.output==='reel'&&d.id===expected);
  for(const count of [d.likes,d.comments])check(count===null||typeof count==='string'&&/^[0-9.,KM ]{1,20}$/.test(count));
  check(d.author===null||typeof d.author==='string'&&/^[\w.]{1,64}$/.test(d.author));
  check((d.published===null||Number.isFinite(Date.parse(d.published)))&&Number.isFinite(Date.parse(d.observed)));
  check(d.likes||d.comments||d.published||d.author);
  return {status:'ok',output:'reel',data:{id:d.id,author:d.author,likes:d.likes,comments:d.comments,
    published:d.published,observed:d.observed}};
}
export function createSessionBridge(options){return createAdapter(options,false)}
export function createReelBridge(options){return createAdapter(options,true)}
function createAdapter({db,resource,workspaceId,appId,endpoint,allowUser,allowDevice,jobTtlMs=900000,extensions,sessionSites=[]},reels){
  const sessions=sessionRegistry(sessionSites);
  if(!reels)check(sessions.origins.length>0);
  check(Number.isSafeInteger(jobTtlMs)&&jobTtlMs>=30000&&jobTtlMs<=900000);
  const base=urlOf(resource);
  check(base.pathname==='/api/workspace-apps/v1'&&appId&&workspaceId&&typeof allowUser==='function'&&typeof allowDevice==='function');
  endpoint=urlOf(endpoint).href;
  const sql=(text,...args)=>db.prepare(text).bind(...args);
  const first=(text,...args)=>sql(text,...args).first();
  const scope=JSON.stringify([base.href,workspaceId,appId,endpoint]);
  async function owner(token){
    check(typeof token==='string'&&token.length);
    const response=await fetch(base.href+'/identity',{headers:{authorization:'Bearer '+token},
      redirect:'manual',signal:AbortSignal.timeout(8000)});
    check(response.status===200);
    const id=await json(response);
    check(id.contractVersion==='workspace-apps-v1'&&id.workspace?.id===workspaceId&&
      id.application?.appId===appId&&id.principal?.type==='workspace_user'&&id.principal.id&&
      await allowUser(id.principal.id)===true);
    return hash(JSON.stringify([scope,id.principal.id]));
  }
  const active='EXISTS (SELECT 1 FROM cw_bridge_devices d WHERE d.device=cw_bridge_jobs.device AND d.scope=? AND d.keyhash=? AND d.active=1)';
  // The existing URL column already holds typed session keys. Keep old rows unchanged.
  function splitKey(key){
    if(!key.startsWith('profile:'))return {url:key};
    check(key[44]===':');
    return {...profileBinding(key.slice(8,44)),url:key.slice(45)};
  }
  async function exchange(body,key,profiles){
    const {device,op,id,lease}=body;
    const keyhash=await hash(key);
    check(await first('SELECT 1 AS ok FROM cw_bridge_devices WHERE device=? AND scope=? AND keyhash=? AND active=1',device,scope,keyhash));
    check(['extensions','claim','check','result'].includes(op));
    const permission=await allowDevice({device,workspaceId,appId,op});
    if(permission==='idle'&&op==='claim')return {job:null};
    check(permission===true);
    if(op==='extensions')return offerExtension(extensions,{workspaceId,appId,endpoint,device},body.installed);
    const now=Date.now();
    if(op==='claim'){
      const job=await first(`UPDATE cw_bridge_jobs SET state='running',lease=? WHERE id=(
        SELECT id FROM cw_bridge_jobs WHERE device=? AND state='queued' AND expires>? AND (? OR url NOT LIKE 'profile:%') ORDER BY expires,id LIMIT 1)
        AND ${active} RETURNING id,lease,url,expires`,crypto.randomUUID(),device,now,profiles?1:0,scope,keyhash);
      if(job){
        Object.assign(job,splitKey(job.url));
        const request=sessions.decode(job.url);
        if(request)return {job:{...job,...request}};
        check(reels);
      }
      return {job:job?{...job,task:'Read public Reel metrics',output:'reel',args:{}}:null};
    }
    const match='device=? AND id=? AND lease=? AND expires>? AND '+active;
    const args=[device,id,lease,now,scope,keyhash];
    const row=await first('SELECT state,url FROM cw_bridge_jobs WHERE '+match,...args);
    check(row);
    Object.assign(row,splitKey(row.url));
    check(row.browserProfileId===body.browserProfileId);
    if(op==='check'){ check(row.state==='running');return {active:true}; }
    check(op==='result');
    const session=sessions.decode(row.url);
    const result=JSON.stringify(session?checkSessionResult(body.result,session.args.site):validated(body.result,reelId(row.url)));
    const digest=await hash(JSON.stringify(body.result));
    check(await first(`UPDATE cw_bridge_jobs SET state='finished',result=?,digest=? WHERE ${match}
      AND (state='running' OR (state='finished' AND digest=?)) RETURNING id`,result,digest,...args,digest));
    return {accepted:id,digest};
  }
  async function enqueue(user,device,requestId,url,ttl,browserProfileId){
      profileBinding(browserProfileId);
      if(browserProfileId)url='profile:'+browserProfileId+':'+url;
      check(typeof requestId==='string'&&/^[a-zA-Z0-9_-]{8,128}$/.test(requestId));
      const row=await first(`INSERT INTO cw_bridge_jobs(id,device,request,url,state,expires)
        SELECT ?,device,?,?,'queued',? FROM cw_bridge_devices WHERE device=? AND scope=? AND owner=? AND active=1
        ON CONFLICT(device,request) DO UPDATE SET request=excluded.request WHERE cw_bridge_jobs.url=excluded.url RETURNING id`,
        crypto.randomUUID(),requestId,url,Date.now()+ttl,device,scope,user);
      check(row);return row.id;
  }
  return {
    async submitSession(token,device,input){
      const user=await owner(token);
      const request=sessions.submit(input);
      return enqueue(user,device,request.requestId,sessions.encode(request),Math.min(jobTtlMs,120000),request.browserProfileId);
    },
    async enroll(token){
      const user=await owner(token), device=crypto.randomUUID(),secret=hex(crypto.getRandomValues(new Uint8Array(32)));
      await sql('INSERT INTO cw_bridge_devices(device,scope,owner,keyhash,active) VALUES(?,?,?,?,1)',device,scope,user,await hash(secret)).run();
      if(!reels)return {version:1,endpoint,device,workspaceId,appId,secret,outputs:['session'],origins:sessions.origins,share:false,allowPost:false};
      return {version:1,endpoint,device,workspaceId,appId,secret,outputs:['reel'],origins:['https://www.instagram.com'],share:false,allowPost:false};
    },
    async submit(token,device,{url,requestId,browserProfileId}){
      const user=await owner(token);
      check(reels);reelId(url);
      return enqueue(user,device,requestId,url,jobTtlMs,browserProfileId);
    },
    async status(token,device,id){
      const user=await owner(token);
      const row=await first(`SELECT j.expires,j.result,j.state FROM cw_bridge_jobs j JOIN cw_bridge_devices d ON d.device=j.device
        WHERE j.id=? AND d.device=? AND d.scope=? AND d.owner=? AND d.active=1`,id,device,scope,user);
      check(row);
      if(row.expires<=Date.now()) return {state:'expired'};
      return row.result?{state:row.state,result:JSON.parse(row.result)}:{state:row.state};
    },
    async revoke(token,device){
      const user=await owner(token);
      check(await first('UPDATE cw_bridge_devices SET active=0 WHERE device=? AND scope=? AND owner=? RETURNING device',device,scope,user));
    },
    async purge(){
      return sql('DELETE FROM cw_bridge_jobs WHERE id IN (SELECT id FROM cw_bridge_jobs WHERE expires<=? LIMIT 100)',Date.now()).run();
    },
    async handle(request){
      const headers={'cache-control':'no-store'};
      try{
        check(request.method==='POST'&&request.url===endpoint&&!request.headers.has('origin')&&request.headers.get('content-type')==='application/json');
        const key=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization')||'')?.[1];
        check(key);
        return Response.json(await exchange(await json(request),key,request.headers.get('x-cw-browser-profiles')==='1'),{headers});
      }catch{return Response.json({error:'bridge_denied'},{status:403,headers});}
    }
  };
}
