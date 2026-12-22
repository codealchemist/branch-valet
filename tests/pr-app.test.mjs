import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,verify} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installation,appToken,scopes,useAppForWrites} from '../src/pr-app.mjs';

test('App verifies installation and limits review tokens to the selected repo',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'app-test-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const config={issuer:'123',slug:'codealchemist',keyPath:join(dir,'test.pem')};
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 await writeFile(config.keyPath,privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
 const calls=[];
 const info={id:42,app_slug:config.slug,permissions:{pull_requests:'write'}};
 const connect=()=>installation('user/project',config,async(url,opts)=>{
   calls.push({url,...opts});
   return Response.json(url.endsWith('/installation')?info:{token:'test',permissions:info.permissions});
 });
 const app=await connect();
 const [header,payload,sig]=calls[0].headers.Authorization.slice(7).split('.');
 assert.equal(JSON.parse(Buffer.from(payload,'base64url')).iss,'123');
 assert.ok(verify('RSA-SHA256',Buffer.from(header+'.'+payload),publicKey,Buffer.from(sig,'base64url')));
 assert.deepEqual(JSON.parse(calls[1].body),{repositories:['project'],permissions:{pull_requests:'write'}});
 assert.throws(()=>app.post(28,'head','APPROVE','findings'),/advisory comments only/);
 await app.post(28,'head','COMMENT','findings');
 assert.equal(calls[2].headers.Authorization,'Bearer test');
 assert.equal(calls[2].url,'https://api.github.com/repos/user/project/pulls/28/reviews');
 assert.deepEqual(JSON.parse(calls[2].body),{commit_id:'head',event:'COMMENT',body:'findings'});
 info.permissions.pull_requests='read';
 await assert.rejects(connect(),/write access/);
 info.app_slug='other';
 await assert.rejects(connect(),/Expected codealchemist/);
 assert.equal(calls.length,5);
});

test('agent tokens are read-only, host tokens write, and neither falls back',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'app-test-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const config={issuer:'123',slug:'codealchemist',keyPath:join(dir,'test.pem')};
 const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 await writeFile(config.keyPath,privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
 const calls=[];
 const info={id:7,app_slug:config.slug,permissions:{...scopes.host}};
 let granted=scopes.agent;
 const request=async(url,opts)=>{calls.push({url,...opts});
   return Response.json(url.endsWith('/installation')?info:{token:'scoped',expires_at:'2026-12-22T13:00:00Z',permissions:granted,repositories:[{full_name:'user/project'}]});};
 const access=await appToken('user/project',config,scopes.agent,request);
 assert.deepEqual(access,{token:'scoped',expires:'2026-12-22T13:00:00Z',login:'codealchemist[bot]'});
 assert.deepEqual(JSON.parse(calls[1].body),{repositories:['project'],permissions:{contents:'read',issues:'read',pull_requests:'read'}});
 granted={contents:'read'};
 await assert.rejects(appToken('user/project',config,scopes.agent,request),/unexpected scope/);
 granted=scopes.host;
 assert.equal((await appToken('user/project',config,scopes.host,request)).token,'scoped');
 assert.deepEqual(JSON.parse(calls.at(-1).body).permissions,{contents:'write',issues:'write',pull_requests:'write'});
 info.permissions.issues='read';
 await assert.rejects(appToken('user/project',config,scopes.host,request),/Issues read and write access/);
 assert.ok(!('workflows' in scopes.host));
});

test('host processes write as the App and report when it is unavailable',async t=>{
 const previous=process.env.GH_TOKEN;
 t.after(()=>{if(previous===undefined)delete process.env.GH_TOKEN;else process.env.GH_TOKEN=previous;});
 process.env.GH_TOKEN='personal';
 const statuses=[];
 let stop=await useAppForWrites('user/project',{onStatus:x=>statuses.push(x),mint:async()=>({token:'app',login:'codealchemist[bot]',expires:'soon'})});
 stop();
 assert.equal(process.env.GH_TOKEN,'app');
 assert.deepEqual(statuses[0],{login:'codealchemist[bot]',expires:'soon'});
 process.env.GH_TOKEN='personal';
 stop=await useAppForWrites('user/project',{onStatus:x=>statuses.push(x),mint:async()=>{throw Error('needs Contents read and write access');}});
 stop();
 assert.equal(process.env.GH_TOKEN,'personal');
 assert.match(statuses[1].error,/Contents read and write/);
});
