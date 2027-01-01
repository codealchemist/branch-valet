const upstream='http://host.docker.internal:11434';
const routes=new Map([
  ['GET /api/tags','/api/tags'],
  ['GET /v1/models','/v1/models'],
  ['POST /v1/chat/completions','/v1/chat/completions'],
  ['POST /v1/completions','/v1/completions'],
  ['POST /v1/embeddings','/v1/embeddings']
]);

export function forwardTarget(method,requestTarget){
  let incoming;
  try{incoming=new URL(requestTarget,'http://127.0.0.1');}catch{return;}
  const path=routes.get(method+' '+incoming.pathname);
  if(!path||incoming.origin!=='http://127.0.0.1')return;
  return new URL(path+incoming.search,upstream);
}
