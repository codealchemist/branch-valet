import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../src/osv-database.mjs';
import {parseScan,scanArgs,scannerImage} from '../src/osv-scanner.mjs';
import {securityChecks} from '../src/security.mjs';

const lock=JSON.stringify({lockfileVersion:3,packages:{'':{},'node_modules/demo':{version:'1.0.0',integrity:'abc'}}});
const pair=['{}',lock];
function response(score,version='1.0.0'){
  const pkg={package:{name:'demo',version,ecosystem:'npm'}};
  if(score!==undefined){
    pkg.groups=[{ids:['GHSA-1'],aliases:['CVE-123'],max_severity:score}];
    pkg.vulnerabilities=[{id:'GHSA-1',summary:'Demo finding'}];
  }
  return {report:{results:[{packages:[pkg]}]},code:score===undefined?0:1,stderr:'Loaded npm local db from /db/osv-scalibr/npm/all.zip'};
}
function setup(){
  let time=10000,revision='one',count=0,score='8.5';
  const config={cacheHours:1,npmAudit:{enabled:true,required:false}};
  const opts={db:{fresh:()=>true,ensure:async()=>({revision,path:'archive'})},
    now:()=>time,config,resolveImage:async()=> 'image-id',
    scan:async file=>{count++;return response(score,JSON.parse(file).packages['node_modules/demo'].version);},
    npm:async()=>[]};
  return {opts,config,count:()=>count,tick:ms=>time+=ms,update:id=>revision=id,severity:s=>score=s};
}
test('OSV inputs are read-only and the scanner is pinned and offline',()=>{
  const args=scanArgs('worker','/snapshot','/lock');
  assert.match(scannerImage,/@sha256:[a-f0-9]{64}$/);
  assert.equal(args[args.indexOf('--network')+1],'none');
  assert.ok(args.includes('--read-only')&&args.includes('--offline')&&args.includes('--pull=never'));
  assert.equal(args.filter(a=>a.endsWith(',readonly')).length,2);
  assert.doesNotMatch(args.join(' '),/GH_TOKEN|docker.sock|--download|--call-analysis|--config/);
});
test('operational errors, missing database and incomplete inventory fail closed',()=>{
  assert.deepEqual(parseScan(response(),lock),[]);
  for(const change of [{stderr:''},{code:2},{code:1},{report:{results:[]}}])
    assert.throws(()=>parseScan({...response(),...change},lock));
  assert.throws(()=>parseScan(response(undefined,'2.0.0'),lock));
  assert.equal(parseScan(response('9.3'),lock)[0].severity,'critical');
  assert.equal(parseScan(response(''),lock)[0].severity,'unknown');
  const malware=response('1.0');
  malware.report.results[0].packages[0].groups[0].aliases.push('MAL-2026-123');
  assert.equal(parseScan(malware,lock)[0].severity,'malicious');
});
test('cache follows database, scanner, policies, packages, integrity and expiry',async()=>{
  const f=setup();
  let cache;
  const run=async(files=pair)=>cache=await securityChecks(f.opts)(files,{cache});
  const first=await run();
  assert.equal(await run(),first);
  assert.equal(f.count(),1);
  f.update('two');
  assert.equal((await run()).risk,first.risk);
  f.opts.scanner='new scanner';await run();
  f.opts.policy='changed rules';await run();
  f.opts.resolveImage=async()=>'updated npm';await run();
  f.tick(3600000);await run();
  assert.equal(f.count(),6);
  assert.notEqual((await run(['{}',lock.replace('abc','xyz')])).risk,first.risk);
  assert.notEqual((await run(['{}',lock.replace('1.0.0','2.0.0')])).risk,first.risk);
  f.severity('9.8');
  assert.notEqual((await run()).risk,first.risk);
  assert.equal(f.count(),9);
});
test('npm outages warn by default, expire quickly and can be required or disabled',async()=>{
  const f=setup();
  f.opts.npm=async()=>{throw Error('unreachable');};
  const check=securityChecks(f.opts);
  const cache=await check(pair,{});
  assert.match(cache.summary,/unavailable/);
  assert.equal(cache.findings.length,1);
  assert.equal(cache.expires-cache.checked,300000);
  f.config.npmAudit.required=true;
  await assert.rejects(check(pair,{cache}),/unreachable/);
  f.config.npmAudit={enabled:false,required:false};
  f.opts.resolveImage=async()=>assert.fail();
  assert.match((await securityChecks(f.opts)(pair,{cache})).summary,/disabled/);
  f.opts.scan=async()=>{throw Error('OSV unavailable');};
  await assert.rejects(securityChecks(f.opts)(pair,{}),/OSV unavailable/);
});
test('publish only validated snapshots and retain the previous copy on refresh failure',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'osv-db-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let data='first',time=Date.now(),downloads=0;
  const db=database({dir,now:()=>time,refreshHours:24,
    schedule:async(kind,options,run)=>run({container:'test'}),
    downloadFile:path=>{downloads++;writeFileSync(path,data);},
    validate:path=>{if(readFileSync(path,'utf8')==='broken')throw Error('bad zip');}});
  const first=await db.ensure();
  assert.deepEqual(await db.ensure(),first);
  assert.equal(downloads,1);
  time+=86400000;data='broken';
  await assert.rejects(db.ensure(),/bad zip/);
  assert.equal(db.fresh(),undefined);
  assert.equal(db.current().revision,first.revision);
  data='replacement';
  assert.notEqual((await db.ensure()).revision,first.revision);
  assert.equal(readFileSync(first.path,'utf8'),'first');
});
test('a stale database cannot be bypassed by a matching cached scan',async()=>{
  const f=setup();
  const check=securityChecks(f.opts);
  const cache=await check(pair,{});
  f.opts.db.fresh=()=>false;
  f.opts.db.ensure=async()=>{throw Error('refresh unavailable');};
  await assert.rejects(check(pair,{cache}),/refresh unavailable/);
  assert.equal(f.count(),1);
});
test('medium severity appears in warnings and a new high result changes the risk',async()=>{
  const f=setup();
  f.severity('5.5');
  const check=securityChecks(f.opts),cache=await check(pair,{});
  assert.equal(cache.findings.length,0);
  assert.match(cache.warnings[0],/medium.*demo@1.0.0/);
  f.update('new advisories');
  f.severity('7.1');
  const next=await check(pair,{cache});
  assert.notEqual(next.risk,cache.risk);
  assert.match(next.findings[0],/high.*demo@1.0.0/);
});
