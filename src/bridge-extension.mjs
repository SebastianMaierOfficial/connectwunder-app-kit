// This handler is called *after* adapter scope, device authentication and allowDevice.
export async function offerExtension(provider,context,installed){
  if(typeof provider!=='function'||!(installed===null||typeof installed==='string'&&/^[a-f0-9]{64}$/.test(installed)))throw Error('bridge_denied');
  const release=await provider({...context,installed});
  if(!release)return {extension:null};
  const {digest,packet}=release;
  if(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)||typeof packet?.payload!=='string'||packet.payload.length>=360000||
    typeof packet.signature!=='string'||packet.signature.length!==88||typeof packet.publisher!=='string'||packet.publisher.length!==60)throw Error('invalid_extension');
  if(installed===digest)return {extension:null,accepted:digest};
  return {extension:{publisher:packet.publisher,payload:packet.payload,signature:packet.signature}};
}
