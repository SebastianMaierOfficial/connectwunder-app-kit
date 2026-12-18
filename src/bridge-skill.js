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
