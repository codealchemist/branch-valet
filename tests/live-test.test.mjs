import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {connect} from 'node:net';
import {onlyProxy,proxyArgs} from '../src/live-proxy.mjs';
import {openIsolated} from '../src/live-test.mjs';

test('live test opens a Chromium-family browser with a throwaway profile',async()=>{
  const calls=[];
  const run=async(command,args)=>{calls.push([command,...args]);if(args[1]==='Google Chrome')throw Error('missing');};
  const browser=await openIsolated('http://127.0.0.1:5000/','/tmp/profile','http://127.0.0.1:5001',{platform:'darwin',run,env:{}});
  assert.equal(browser,'Chromium');
  assert.deepEqual(calls[1],['open','-na','Chromium','--args','--user-data-dir=/tmp/profile','--no-first-run','--no-default-browser-check',...proxyArgs('http://127.0.0.1:5001'),'--new-window','http://127.0.0.1:5000/']);
  assert.equal(await openIsolated('http://x/','/tmp/p','http://127.0.0.1:1',{platform:'linux',run:async()=>{throw Error('none');},env:{}}),null);
});

test('the browser of a live test reaches its own address and nothing else',async t=>{
  const serve=async name=>{
    const server=createServer((incoming,response)=>response.end(name+' '+incoming.method+' '+incoming.url+' '+incoming.headers.host+' '+('proxy-connection' in incoming.headers)));
    server.on('upgrade',(incoming,socket)=>socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\nhello'));
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
    return '127.0.0.1:'+server.address().port;
  };
  const app=await serve('app'),other=await serve('other'),proxy=await onlyProxy('http://'+app+'/');
  t.after(()=>proxy.close());
  const port=Number(new URL(proxy.url).port);
  const get=(path,method='GET')=>new Promise((resolve,reject)=>{
    const task=request({host:'127.0.0.1',port,path,method,headers:{'proxy-connection':'keep-alive',host:'spoofed.invalid'}},async response=>{let text='';for await(const part of response)text+=part;resolve([response.statusCode,text]);});
    task.once('error',reject);task.end();
  });
  assert.deepEqual(await get('http://'+app+'/a?b=1','POST'),[200,'app POST /a?b=1 '+app+' false']);
  for(const url of ['http://'+other+'/','http://example.com/','https://'+app+'/','http://user@'+app+'/','http://localhost:'+app.split(':')[1]+'/','/a'])
    assert.equal((await get(url))[0],403,url);
  const tunnel=host=>new Promise(resolve=>{
    let text='';const socket=connect(port,'127.0.0.1',()=>socket.write('CONNECT '+host+' HTTP/1.1\r\nHost: '+host+'\r\n\r\n'));
    socket.on('data',part=>{const first=!text;text+=part;if(first&&/ 200 /.test(text))socket.write('GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');});
    socket.on('close',()=>resolve(text));
  });
  assert.match(await tunnel(app),/^HTTP\/1\.1 200 [\s\S]*101 Switching[\s\S]*hello$/);
  for(const host of [other,'example.com:443','169.254.169.254:80'])assert.match(await tunnel(host),/^HTTP\/1\.1 403 /);
});
