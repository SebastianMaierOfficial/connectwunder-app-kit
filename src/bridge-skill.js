// Offline publisher only. Never bundle a signing key with the application.
import {createHash,createPublicKey,sign} from 'node:crypto';
export function signReviewedSkill(manifest, privateKey){
  if(privateKey?.type!=='private'||privateKey.asymmetricKeyType!=='ed25519')throw Error('invalid_signer');
  const bytes=Buffer.from(JSON.stringify(manifest));
  const publicKey=createPublicKey(privateKey).export({format:'der',type:'spki'});
  const hash=value=>createHash('sha256').update(value).digest('hex');
  return {
    id:hash(bytes),url:manifest.url,skillKey:publicKey.toString('base64'),fingerprint:hash(publicKey),
    envelope:{payload:bytes.toString('base64'),signature:sign(null,bytes,privateKey).toString('base64')}
  };
}

// Offline only. Reuse the same protected Ed25519 publisher key across revisions.
export function signBridgeExtension({appId,workspaceId,endpoint,title,revision,expires,permissions,skills=[],rules=[]},privateKey){
  const url=new URL(endpoint);
  if(!appId||!workspaceId||!title||url.href!==endpoint||url.protocol!=='https:'||url.username||url.password||url.search||url.hash||
    !Number.isSafeInteger(revision)||revision<1||!Number.isSafeInteger(expires)||expires<=Date.now()||
    !Array.isArray(skills)||skills.length>32||!Array.isArray(rules)||rules.length>20)throw Error('invalid_extension');
  const {origins,outputs,allowPost,share}=permissions;
  if(typeof allowPost!=='boolean'||typeof share!=='boolean'||!Array.isArray(origins)||!Array.isArray(outputs))throw Error('invalid_permissions');
  const signed=skills.map(s=>{
    if(s.workspaceId!==workspaceId||s.appId!==appId||s.expires<expires||!outputs.includes('skill')||
      !origins.includes(s.origin)||new URL(s.url).origin!==s.origin||s.version===2&&!share)throw Error('invalid_scope');
    return signReviewedSkill(s,privateKey);
  });
  const manifest={schema:1,appId,workspaceId,endpoint,title,revision,expires,permissions:{origins,outputs,share,allowPost},
    skills:signed.map(s=>s.envelope),rules};
  const release=signReviewedSkill(manifest,privateKey);
  if(release.envelope.payload.length>=360000)throw Error('extension_too_large');
  return {packet:{publisher:release.skillKey,...release.envelope},digest:release.id,fingerprint:release.fingerprint,
    skills:signed.map(s=>({id:s.id,url:s.url}))};
}
