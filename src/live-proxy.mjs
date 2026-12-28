// The only way out of the live test browser. Forwards requests for one address and
// refuses every other one, so that a page under test can reach neither the internet nor
// other services on this computer or its network.
import {createServer,request} from 'node:http';
import {connect} from 'node:net';

export async function onlyProxy(target){
  const {host,hostname,port}=new URL(target),sockets=new Set();
  const refuse=response=>{response.writeHead(403,{'content-type':'text/plain','connection':'close'});response.end('Blocked by BranchValet. This browser only reaches '+host+'.\n');};
  const server=createServer((incoming,response)=>{
    let url;
    try{url=new URL(incoming.url);}catch{}
    if(url?.protocol!=='http:'||url.host!==host||url.username)return refuse(response);
    const {'proxy-connection':_,'proxy-authorization':__,...headers}=incoming.headers;
    const outgoing=request({host:hostname,port,method:incoming.method,path:url.pathname+url.search,headers:{...headers,host}},answer=>{
      response.writeHead(answer.statusCode,answer.headers);answer.pipe(response);
    });
    outgoing.on('error',()=>{if(response.headersSent)response.destroy();else{response.writeHead(502);response.end();}});
    response.once('close',()=>outgoing.destroy());
    incoming.pipe(outgoing);
  });
  // Browsers open a tunnel for WebSockets, such as the one that reloads the page.
  server.on('connect',(incoming,socket,head)=>{
    socket.on('error',()=>{});
    if(incoming.url!==host)return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const peer=connect(Number(port),hostname,()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');peer.write(head);peer.pipe(socket);socket.pipe(peer);});
    sockets.add(peer);
    const end=()=>{sockets.delete(peer);peer.destroy();socket.destroy();};
    peer.once('error',end);peer.once('close',end);socket.once('close',end);
  });
  server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
  server.on('clientError',(_,socket)=>socket.destroy());
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {url:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(resolve=>{for(const socket of sockets)socket.destroy();server.close(()=>resolve());})};
}
// Everything goes through the proxy: Chrome sends local addresses around one unless told
// otherwise, and WebRTC and name lookups have ways of their own.
export const proxyArgs=proxy=>['--proxy-server='+proxy,'--proxy-bypass-list=<-loopback>','--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1','--disable-quic','--disable-extensions','--disable-sync','--disable-background-networking','--disable-component-update'];
