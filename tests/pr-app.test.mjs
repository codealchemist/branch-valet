import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,verify} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installation} from '../src/pr-app.mjs';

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
 await app.post(28,'head','APPROVE','findings');
 assert.equal(calls[2].headers.Authorization,'Bearer test');
 assert.equal(calls[2].url,'https://api.github.com/repos/user/project/pulls/28/reviews');
 assert.deepEqual(JSON.parse(calls[2].body),{commit_id:'head',event:'APPROVE',body:'findings'});
 info.permissions.pull_requests='read';
 await assert.rejects(connect(),/write access/);
 info.app_slug='other';
 await assert.rejects(connect(),/Expected codealchemist/);
 assert.equal(calls.length,5);
});
