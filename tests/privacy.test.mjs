import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {allowable,detect,describe,hashKey,inspectFiles,keyFile,parsePolicy,redact,valueHash} from '../src/privacy.mjs';
import {scanSecrets,secretArgs,secretImage} from '../src/secret-scanner.mjs';

const root=mkdtempSync(join(tmpdir(),'privacy-'));
process.env.DISPATCH_STATE_DIR=root;
test.after(()=>rmSync(root,{recursive:true,force:true}));

// Keys are made for each run and joined numbers stay split, so this file has
// nothing to find in it.
const pair=generateKeyPairSync('ec',{namedCurve:'P-256'});
const PRIVATE=pair.privateKey.export({type:'pkcs8',format:'pem'}),PUBLIC=pair.publicKey.export({type:'spki',format:'pem'});
const mail=(user,host='acme-corp.io')=>user+'@'+host;
const types=(text,options)=>detect(text,options).map(item=>item.type);
const file=(path,text,extra={})=>({path,commit:'c'.repeat(40),id:'blob',buffer:Buffer.from(text),before:[],...extra});
const inspect=(files,options={})=>inspectFiles(files,{scan:async()=>[],...options});

test('private and public keys are found by content, also escaped, indented or in a diff',()=>{
  for(const text of [PRIVATE,JSON.stringify({key:PRIVATE}),PRIVATE.replace(/^/gm,'    '),PRIVATE.replace(/^/gm,'+'),PRIVATE.replaceAll('\n','\r\n')])
    assert.deepEqual(types(text),['private-key'],text.slice(0,40));
  assert.deepEqual(types(PUBLIC),['public-key']);
  assert.deepEqual(types('ssh-ed'+'25519 AAAA'+'C3Nz'.repeat(16)+' ana@laptop'),['public-key']);
  assert.deepEqual(types(JSON.stringify(pair.privateKey.export({format:'jwk'}))),['private-key']);
  assert.deepEqual(types(JSON.stringify(pair.publicKey.export({format:'jwk'}))),['public-key']);
  // Code that only names the header holds no key.
  assert.deepEqual(types("if(text.startsWith('-----BEGIN PRIVATE KEY-----'))throw Error('no');"),[]);
  assert.deepEqual(types('/-----BEGIN [^-]*PRIVATE KEY-----[\\s\\S]*?-----END/'),[]);
});
test('binary keys are recognized without their extension',()=>{
  assert.equal(keyFile(pair.privateKey.export({type:'pkcs8',format:'der'}))[0],'private-key');
  assert.equal(keyFile(pair.privateKey.export({type:'sec1',format:'der'}))[0],'private-key');
  assert.match(keyFile(pair.privateKey.export({type:'pkcs8',format:'der',cipher:'aes-256-cbc',passphrase:'x'}))[1],/Encrypted private key/);
  assert.equal(keyFile(pair.publicKey.export({type:'spki',format:'der'}))[0],'public-key');
  assert.equal(keyFile(Buffer.from('0 plain text that starts with the same byte as a key file')),null);
});
test('passwords are found in addresses and assignments, placeholders are not',()=>{
  const word='h4rd'+'-2-guess';
  assert.deepEqual(types('postgres://app:'+word+'@db.acme.io/main'),['credential']);
  assert.deepEqual(types('const db='+JSON.stringify({password:word})),['credential']);
  for(const text of ['postgres://user:password@localhost/db','password: "${DB_PASSWORD}"','password: "changeme"','secret = "<your secret>"','const token=read("password")','https://example.com:8080/a@b'])
    assert.deepEqual(types(text),[],text);
});
test('personal data is found, documentation values and look-alikes are not',()=>{
  const found={
    email:['write to '+mail('ana.perez'),'"author": "Ana <'+mail('ana')+'>"'],
    phone:['+54 9 11 '+'2345-6789','tel: (011) '+'4321-8765'],
    card:['4539 1488 '+'0343 6467','4539148803'+'436467'],
    bank:['GB82 WEST 1234 '+'5698 7654 32','28505909400'+'90418135201'],
    id:['20-12345'+'678-6','DNI 12.345'+'.678','CUIL: 201234'+'56786'],
    path:['/Users'+'/ana/dev/app','C:\\Users'+'\\ana\\app','/home'+'/ana.p/x'],
    host:['http://10.20.'+'30.40:8080','https://wiki.acme'+'.internal/x']
  };
  for(const [type,texts] of Object.entries(found))for(const text of texts)assert.deepEqual(types(text),[type],text);
  for(const text of ['ana@example.com','git@github.com:o/r.git','1+me@users.noreply.github.com','noreply@anthropic.com','icon@2x.png','pkg@1.2.3','user@host',
    '+1 202 555 0123','2026-12-23T19:18:15+00:00','a +12345','4242 4242 4242 4242','1798051787648','1234567890123456','20-12345678-0','123-45-6789',
    '/Users/you/dev','/home/runner/work','/home/agent','192.168.1.1','10.0.0.0/8','version 10.2.3','host.docker.internal','config.internal=1','settings.local.json','1.10.20.30.40'])
    assert.deepEqual(types(text),[],text);
  assert.deepEqual(types('Thanks to ana  PÉREZ, and Ana Pérezson',{people:['Ana Pérez']}),['name']);
});
test('an email inside a key comment belongs to the key',()=>{
  assert.deepEqual(types('ssh-r'+'sa AAAA'+'B3Nz'.repeat(20)+' '+mail('ana')),['public-key']);
});

test('findings say where to look and never contain the value',async()=>{
  const secret=mail('ana.perez'),items=await inspect([file('src/a.js','// one\n// ask '+secret+' or '+mail('other')+'\n'),file('key.txt',PRIVATE)]);
  assert.deepEqual(items.map(item=>[item.type,item.path,item.line]),[['private-key','key.txt',1],['email','src/a.js',2],['email','src/a.js',2]]);
  const saved=JSON.stringify(items);
  for(const value of [secret,'perez',mail('other'),PRIVATE.split('\n')[1]])assert.ok(!saved.includes(value));
  assert.match(items[1].context,/^\/\/ ask ••• or •••$/);
  assert.match(describe(items[1]),/^Email address · src\/a\.js:2 · commit c{10} · a…@…\.io$/);
});
test('the same value in one file is one finding, in another file it asks again',async()=>{
  const secret=mail('ana'),items=await inspect([file('a',secret),file('a','x '+secret),file('b',secret)]);
  assert.deepEqual(items.map(item=>[item.path,item.count]),[['a',2],['b',1]]);
  assert.notEqual(items[0].key,items[1].key);
  assert.equal(items[0].hash,items[1].hash);
});
test('values that were in the previous version or are published already do not ask',async()=>{
  const old=mail('old'),items=await inspect([file('a',old+' '+mail('new'),{before:[Buffer.from(old)]}),file('b',mail('known')+'\n'+PRIVATE)],
    {known:async values=>new Set(values.filter(value=>value===mail('known')||PRIVATE.includes(value)))});
  assert.deepEqual(items.map(item=>[item.path,item.type,item.published]),[['b','private-key',true],['a','email',false]]);
});
test('names and addresses of collaborators are matched against the history',async()=>{
  const items=await inspect([file('NOTES.md','Ask Ana Perez, '+mail('ana'))],{people:['Ana Perez'],emails:[mail('ana')]});
  assert.deepEqual(items.map(item=>item.title).sort(),['Email address of a collaborator','Name of a collaborator']);
});
test('environment files, documents, new images and hidden text encodings are covered',async()=>{
  const png=Buffer.from([137,80,78,71,0,0,1]);
  const items=await inspect([file('.env.production','PORT=80\n'),file('.env.example','PORT=80\n'),file('report.pdf','%PDF'),file('new.png','',{buffer:png}),
    file('old.png','',{buffer:png,before:[png]}),file('model.glb','',{buffer:png}),{...file('huge.bin',''),buffer:null},file('wide.txt','',{buffer:Buffer.from('\ufeff'+mail('ana'),'utf16le')})]);
  assert.deepEqual(items.map(item=>item.path).sort(),['.env.production','huge.bin','new.png','report.pdf','wide.txt']);
});

test('a policy allows personal data by path, never keys or credentials',async()=>{
  const policy=parsePolicy(JSON.stringify({allow:[{path:'AUTHORS',type:'email',reason:'Credits'},{path:'tests/fixtures/**',type:['email','phone'],reason:'Samples'}]}));
  assert.deepEqual(policy.problems,[]);
  const items=await inspect([file('AUTHORS',mail('ana')+' /Users'+'/ana/x'),file('tests/fixtures/a/b.json',mail('ana')),file('docs/AUTHORS',mail('ana')),file('tests/fixtures/k',PRIVATE)],{policy});
  assert.deepEqual(items.map(item=>[item.type,item.path]).sort(),[['email','docs/AUTHORS'],['path','AUTHORS'],['private-key','tests/fixtures/k']]);
  for(const type of ['private-key','public-key','credential','policy','other']){
    assert.ok(!allowable.includes(type));
    const {allow,problems}=parsePolicy(JSON.stringify({allow:[{path:'**',type,reason:'x'}]}));
    assert.equal(allow.length,0);assert.match(problems[0],/entry 1 needs a type/);
  }
  assert.match(parsePolicy('{').problems[0],/not valid JSON/);
  assert.match(parsePolicy('{"allow":[{"path":"a","type":"email"}]}').problems[0],/needs a reason/);
});
test('a policy change is always a finding and commit messages cannot be allowed by path',async()=>{
  const policy=parsePolicy(JSON.stringify({allow:[{path:'**',type:'email',reason:'All'}]}));
  const items=await inspect([file('.branch-valet/privacy.json','{"allow":[]}'),{place:'Commit message',commit:'d'.repeat(40),buffer:Buffer.from(mail('ana')),before:[]}],{policy});
  assert.deepEqual(items.map(item=>[item.type,item.path,item.allowable]),[['policy','.branch-valet/privacy.json',false],['email','Commit message',false]]);
});

test('a policy names text on GitHub by its scope, and ** never covers it',()=>{
  const {allow,problems}=parsePolicy(JSON.stringify({allow:[{path:'github:issues',type:'email',reason:'r'},{path:'github:wiki',type:'email',reason:'r'}]}));
  assert.equal(allow.length,1);assert.match(problems[0],/github:issues, github:pulls, github:reviews/);
});
test('scanner results become findings, but not twice for the same key',async()=>{
  const token='ghp_'+'a1B2'.repeat(9),scan=async files=>files.flatMap((item,i)=>[
    ...(item.text.includes(token)?[{file:i,rule:'github-pat',value:token,line:2}]:[]),
    ...(item.text.includes('BEGIN PRIVATE')?[{file:i,rule:'private-key',value:PRIVATE.trim(),line:1}]:[])]);
  const items=await inspect([file('a.js','x\nconst t="'+token+'"'),file('k.pem',PRIVATE)],{scan});
  assert.deepEqual(items.map(item=>[item.type,item.path,item.line]),[['private-key','k.pem',1],['credential','a.js',2]]);
  assert.ok(!JSON.stringify(items).includes(token));
});
test('keys, credentials and accepted values are masked for agents and logs',()=>{
  const token='zq'+'81-Xk_'.repeat(4),text='diff --git a/k b/k\n+'+PRIVATE.trim().replaceAll('\n','\n+')+'\n+t="'+token+'" '+mail('ana')+'\n';
  const plain=redact(text);
  assert.ok(!plain.includes(PRIVATE.split('\n')[1])&&plain.includes(token)&&plain.includes(mail('ana')));
  assert.equal(plain.split('\n').length,text.split('\n').length);
  assert.ok(plain.split('\n').slice(1,-1).every(line=>line.startsWith('+')));
  const accepted=redact(text,[valueHash(token),valueHash(mail('ana'))]);
  assert.ok(!accepted.includes(token)&&!accepted.includes(mail('ana')));
});
test('hashes use a private local key',()=>{
  valueHash('x');
  assert.equal(statSync(join(root,'privacy.key')).mode&0o777,0o600);
  assert.deepEqual(hashKey(root),readFileSync(join(root,'privacy.key')));
  assert.deepEqual(readdirSync(root),['privacy.key']);
});

test('the scanner is pinned, offline, read-only and told to ignore inline exceptions',()=>{
  const args=secretArgs('worker','/copies');
  assert.match(secretImage,/@sha256:[a-f0-9]{64}$/);
  assert.equal(args[args.indexOf('--network')+1],'none');
  for(const flag of ['--read-only','--pull=never','--ignore-gitleaks-allow'])assert.ok(args.includes(flag));
  assert.match(args[args.indexOf('--mount')+1],/,readonly$/);
  assert.doesNotMatch(args.join(' '),/GH_TOKEN|docker\.sock|--config/);
});
test('a scan that fails or finds nothing at all is never a clean result',async()=>{
  const schedule=(kind,options,work)=>work({container:'scan'});
  let dir;
  const scanner=reply=>async(file,args)=>{
    dir=/src=([^,]+)/.exec(args[args.indexOf('--mount')+1])[1];
    const probe=/"(.*)"/.exec(readFileSync(join(dir,'canary'),'utf8'))[1];
    assert.deepEqual(readdirSync(dir),['0','1.yaml','canary']);
    const {code,report}=reply(probe),output={stdout:typeof report==='string'?report:JSON.stringify(report),stderr:''};
    if(code)throw Object.assign(Error('exit'),{code,...output});
    return output;
  };
  const files=[{path:'.gitleaks.toml',text:'a'},{path:'k8s/x.yaml',text:'b'}],scan=reply=>scanSecrets(files,{run:scanner(reply),schedule});
  const hit=probe=>({RuleID:'github-pat',File:'/input/canary',Secret:probe,StartLine:1});
  assert.deepEqual(await scan(probe=>({code:9,report:[hit(probe),{RuleID:'r',File:'/input/1.yaml',Secret:'s',StartLine:3}]})),[{file:1,rule:'r',value:'s',line:3}]);
  assert.ok(!existsSync(dir));
  await assert.rejects(scan(()=>({code:0,report:[]})),/did not confirm/);
  await assert.rejects(scan(()=>({code:9,report:'{'})),/invalid JSON/);
  await assert.rejects(scan(()=>({code:1,report:[]})),/failed \(1\)/);
  await assert.rejects(scan(()=>({code:125,report:[]})),/branch-valet security-setup/);
  assert.ok(!existsSync(dir));
  assert.deepEqual(await scanSecrets([],{run(){throw Error('not needed');}}),[]);
});
test('a new image has its own label, and earlier acceptances of files still count',async()=>{
  const image={path:'docs/a.png',commit:'c',id:'1',buffer:Buffer.from('\0png'),before:[]},scan=async()=>[];
  assert.equal((await inspectFiles([image],{scan}))[0].type,'image');
  assert.equal((await inspectFiles([{...image,path:'a.zip'}],{scan}))[0].type,'file');
  for(const type of ['file','image'])assert.deepEqual(await inspectFiles([image],{scan,policy:parsePolicy(JSON.stringify({allow:[{path:'docs/**',type,reason:'r'}]}))}),[]);
});

test('every change to the settings of BranchValet stops, also with a policy that allows everything',async()=>{
  const policy=parsePolicy(JSON.stringify({allow:[{path:'**',type:['email','file'],reason:'All'}]}));
  const items=await inspect([file('.branch-valet/config.json','{"agents":{"review":9}}'),file('.branch-valet/release.json','{}'),{...file('.branch-valet/privacy.json','(deleted)'),deleted:true},file('docs/.branch-valet/config.json','{}')],{policy});
  assert.deepEqual(items.map(item=>[item.type,item.path,item.allowable]).sort(),[['policy','.branch-valet/config.json',false],['policy','.branch-valet/privacy.json',false],['policy','.branch-valet/release.json',false]]);
  assert.match(items.find(item=>/privacy/.test(item.path)).title,/^Deletes/);
});
