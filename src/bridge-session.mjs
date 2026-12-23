// Identical session contract for Node and Web API hosts. No browser instructions from a job.
function requireSession(condition){if(!condition)throw Error('bridge_denied')}
const fields=(obj,list)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).sort().join(',')===list;
// Omission addresses the original device profile. Never coerce null, a path or an empty string.
export function profileBinding(browserProfileId){
  if(browserProfileId===undefined)return {};
  requireSession(typeof browserProfileId==='string'&&browserProfileId.length===36&&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(browserProfileId));
  return {browserProfileId};
}
export function sessionRegistry(entries=[]){
  requireSession(Array.isArray(entries)&&entries.length<=20);
  const sites=new Map();
  for(const entry of entries){
    requireSession(fields(entry,'site,url')&&typeof entry.site==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(entry.site)&&!sites.has(entry.site));
    const u=new URL(entry.url);
    requireSession(entry.url===u.origin+u.pathname&&u.protocol==='https:'&&entry.url.length<=1024);
    sites.set(entry.site,entry.url);
  }
  function job(site){
    requireSession(sites.has(site));
    return {task:'Check website session',output:'session',url:sites.get(site),args:{site}};
  }
  return {
    origins:[...new Set([...sites.values()].map(url=>new URL(url).origin))],
    submit({browserProfileId,...input}){
      requireSession(fields(input,'requestId,site')&&typeof input.requestId==='string'&&/^[a-zA-Z0-9_-]{8,128}$/.test(input.requestId));
      return {...job(input.site),requestId:input.requestId,...profileBinding(browserProfileId)};
    },
    // D1 uses the existing URL column. A typed key cannot collide with a public HTTPS URL.
    encode({args,url}){return 'session:'+args.site+':'+url},
    decode(key){
      if(!key.startsWith('session:'))return null;
      const request=job(key.split(':',3)[1]);
      requireSession(this.encode(request)===key);
      return request;
    }
  };
}
export function checkSessionResult(result,site){
  if(result?.status==='needs_input'){
    requireSession(fields(result,'reason,status')&&['permission_required','verification_required','profile_unavailable','paused','interrupted','review_required'].includes(result.reason));
    return result;
  }
  requireSession(fields(result,'data,output,status')&&result.status==='ok'&&result.output==='session'&&fields(result.data,'observed,site,state'));
  const data=result.data;
  requireSession(data.site===site&&['signed_in','signed_out','rate_limited','unknown'].includes(data.state)&&
    typeof data.observed==='string'&&data.observed.length===24&&new Date(data.observed).toISOString()===data.observed);
  return result;
}

// UI helper. Never keep a previous positive result while checking or after expiry.
export function sessionState(response,site,now=Date.now()){
  if(response?.state==='queued'||response?.state==='running')return 'checking';
  if(response?.state!=='finished')return 'unknown';
  try{
    const result=checkSessionResult(response.result,site);
    if(result.status==='needs_input')return ['permission_required','verification_required','profile_unavailable'].includes(result.reason)?result.reason:'unknown';
    const age=now-Date.parse(result.data.observed);
    return age>=-5000&&age<=120000?result.data.state:'unknown';
  }catch{return 'unknown'}
}
