// A short-lived CONNECT proxy for the dependency builder. The only permitted
// destination is the public npm registry; the builder has no other network route.
import {lookup} from 'node:dns/promises';
import {createServer,connect} from 'node:net';

function publicAddress(address){
  if(address.includes(':')){
    const value=address.toLowerCase();
    return /^[23]/.test(value)&&!value.startsWith('2001:db8:');
  }
  const octets=address.split('.').map(Number),[a,b,c]=octets;
  if(octets.length!==4||octets.some(n=>!Number.isInteger(n)||n<0||n>255))return false;
  return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||
    a===192&&(b===0||b===168||b===2&&c===0||b===88&&c===99)||a===100&&b>=64&&b<=127||
    a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}

const server=createServer(client=>{
  client.setTimeout(10000,()=>client.destroy());
  let buffered=Buffer.alloc(0),finished=false;
  function reject(){if(finished)return;finished=true;client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');}
  function first(data){
    if(finished)return;
    buffered=Buffer.concat([buffered,data]);
    if(buffered.length>8192)return reject();
    const end=buffered.indexOf('\r\n\r\n');
    if(end<0)return;
    const header=buffered.subarray(0,end+4).toString('latin1');
    const match=/^CONNECT registry\.npmjs\.org:443 HTTP\/1\.[01]\r\n/i.exec(header);
    if(!match)return reject();
    client.setTimeout(0);
    client.off('data',first);
    let upstream;
    const fail=()=>{client.destroy();upstream?.destroy();};
    client.on('error',()=>upstream?.destroy());
    void lookup('registry.npmjs.org',{all:true}).then(records=>{
      const destination=records.find(record=>publicAddress(record.address));
      if(!destination)return reject();
      upstream=connect({host:destination.address,family:destination.family,port:443});
      upstream.on('error',fail);
      upstream.once('connect',()=>{
        finished=true;
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        const extra=buffered.subarray(end+4);
        if(extra.length)upstream.write(extra);
        client.pipe(upstream);upstream.pipe(client);
      });
    }).catch(reject);
  }
  client.on('data',first);
});
server.listen(3128,'0.0.0.0');
