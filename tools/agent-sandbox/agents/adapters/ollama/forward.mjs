// Pi opens a tunnel for every model URL. The proxy allows no tunnel to this computer,
// so Pi talks to this address, which is not sent through the proxy. Only the list of
// models and the /v1/ API go on, through the proxy, to Ollama.
import {createServer} from 'node:http';

const host='127.0.0.1',port=11434,upstream='http://host.docker.internal:11434';
const allowed=(method,path)=>(method==='GET'&&path==='/api/tags')||((method==='GET'||method==='POST')&&path.startsWith('/v1/'));

const server=createServer(async(req,res)=>{
  const url=new URL(req.url||'/',`http://${host}:${port}`);
  if(!allowed(req.method,url.pathname)){res.writeHead(403,{'content-type':'text/plain'});res.end('This path is not allowed.');return;}
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  const stop=new AbortController();
  req.on('close',()=>stop.abort());
  try{
    const answer=await fetch(upstream+url.pathname+url.search,{
      method:req.method,
      headers:{'content-type':req.headers['content-type']||'application/json',authorization:req.headers.authorization||'Bearer ollama'},
      body:req.method==='GET'||req.method==='HEAD'?undefined:Buffer.concat(chunks),
      signal:stop.signal
    });
    const type=answer.headers.get('content-type');
    res.writeHead(answer.status,type?{'content-type':type}:{});
    if(answer.body)for await(const chunk of answer.body)res.write(chunk);
    res.end();
  }catch{
    if(!res.headersSent)res.writeHead(502,{'content-type':'text/plain'});
    res.end('Ollama did not answer.');
  }
});

server.on('error',error=>{
  if(error.code==='EADDRINUSE')process.exit(0);
  console.error(error);
  process.exit(1);
});
server.listen(port,host);
