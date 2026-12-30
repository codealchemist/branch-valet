import {test} from 'node:test';
import assert from 'node:assert/strict';
import {combine,compare,describeFinding,npmAdvisories} from '../src/advisories.mjs';
import {approvalView} from '../src/review-screen.mjs';
import {securityChecks} from '../src/security.mjs';

function fixture(version='1.0.0',integrity='abc',dev=false){
  const pkg={dependencies:{parent:'3.0.0'}};
  return [JSON.stringify(pkg),JSON.stringify({lockfileVersion:3,packages:{
    '':pkg,'node_modules/parent':{version:'3.0.0',dependencies:{demo:version}},
    'node_modules/demo':{version,integrity,dev}
  }})];
}
const osv={name:'demo',version:'1.0.0',ids:['GHSA-abcd-1234-demo','CVE-2025-1234'],severity:'high',
  score:'7.4',summary:'One problem',fixes:['1.0.2']};
const npmReport={vulnerabilities:{
  parent:{via:['demo'],severity:'high'},
  demo:{severity:'high',via:[{title:'Same problem',source:42,severity:'critical',cvss:{score:9.4},
    nodes:['node_modules/demo'],url:'https://github.com/advisories/GHSA-abcd-1234-demo'}]}
}};
const pair=fixture();
const npm=npmAdvisories(npmReport,JSON.parse(pair[1]));
const baseline=combine(pair,[osv]);

test('deduplicate OSV and npm aliases, keep strongest severity, fix and relationship',()=>{
  const records=combine(pair,[osv,...npm]);
  assert.equal(records.length,1);
  const [v]=records;
  assert.equal(v.score,9.4);
  assert.equal(v.severity,'critical');
  assert.deepEqual(v.sources,['OSV','npm audit']);
  assert.deepEqual(v.parents,['parent@3.0.0']);
  assert.deepEqual(v.fixes,['1.0.2']);
  assert.equal(v.direct,false);
  assert.deepEqual(v.ids,['CVE-2025-1234','GHSA-abcd-1234-demo','NPM-42']);
  assert.deepEqual(combine(pair,[...npm,osv]),records);
});
test('bridging aliases merge transitively without conflating other advisories or versions',()=>{
  const [pkg,raw]=fixture();
  const lock=JSON.parse(raw);
  lock.packages['node_modules/parent/node_modules/demo']={version:'2.0.0'};
  const records=combine([pkg,JSON.stringify(lock)],[{...osv,ids:['CVE-2025-1234']},...npm,osv,
    {...osv,version:'2.0.0'},{...osv,ids:['CVE-2025-1235']}]);
  assert.equal(records.length,3);
  assert.deepEqual(records.find(v=>v.sources.length===2).parents,[]);
  assert.deepEqual(records.find(v=>v.version==='2.0.0').parents,['parent@3.0.0']);
});
test('existing risk is visible without a pause, known malware still blocks',()=>{
  const existing=compare(baseline,baseline);
  assert.equal(existing[0].status,'existing');
  assert.equal(existing[0].blocking,false);
  const malicious=combine(pair,[{...osv,ids:['MAL-123']}]);
  assert.equal(compare(malicious,malicious)[0].blocking,true);
  assert.equal(compare(baseline,[])[0].status,'resolved');
  assert.equal(compare(combine(pair,npm),[],{incomplete:true})[0].status,'unconfirmed');
});
test('version, integrity, severity and runtime exposure changes are material',()=>{
  const [newVersion]=compare(baseline,combine(fixture('1.1.0'),[{...osv,version:'1.1.0'}]));
  assert.equal(newVersion.status,'version changed');
  assert.match(describeFinding(newVersion),/Base 1.0.0/);
  const [changed]=compare(baseline,combine(fixture('1.0.0','other'),[osv]));
  assert.equal(changed.status,'integrity changed');
  const [worse]=compare(baseline,combine(pair,[osv,...npm]));
  assert.equal(worse.status,'worsened');
  const [runtime]=compare(combine(fixture('1.0.0','abc',true),[osv]),baseline);
  assert.equal(runtime.status,'now runtime');
  for(const v of [newVersion,changed,worse,runtime])assert.ok(v.blocking);
  assert.equal(compare([],baseline)[0].risk,compare([],combine(pair,[osv,{...osv,ids:['OTHER']}]))[0].risk);
});
test('approval view shows comparison, score, parents, sources, fix and no environment escapes',()=>{
  const [record]=compare([],combine(pair,[osv,...npm]));
  const view=approvalView({read:()=>({provider:'codex',pending:{kind:'security',sha:'head',base:'abcdef',
    comparison:'1 new · 1 resolved',items:[describeFinding(record)]}})});
  const text=view.render(100,30);
  for(const part of ['Compared with base abcdef','1 new','CVSS 9.4','parent@3.0.0','1.0.2','OSV + npm audit','transitive'])assert.ok(text.includes(part),part);
});
test('scan both revisions on one snapshot and invalidate cache when only the base changes',async()=>{
  let reads=0;
  const paths=[];
  const check=securityChecks({config:{npmAudit:{enabled:false},cacheHours:1},
    db:{fresh:()=>true,ensure:async()=>({path:'db-'+ ++reads,revision:'one'})},
    scan:async(raw,path)=>{
      paths.push(path);
      const version=JSON.parse(raw).packages['node_modules/demo'].version;
      const entry={package:{name:'demo',version,ecosystem:'npm'}};
      if(version==='1.0.0'){
        entry.vulnerabilities=[{id:'GHSA-demo',summary:'test'}];
        entry.groups=[{ids:['GHSA-demo'],max_severity:'8.2'}];
      }
      return {code:entry.groups?1:0,stderr:'Loaded npm local db',report:{results:[{packages:[
        entry,{package:{name:'parent',version:'3.0.0',ecosystem:'npm'}}]}]}};
    }});
  const cache=await check(pair,{baseline:pair});
  assert.equal(cache.counts.existing,1);
  assert.equal(cache.findings.length,0);
  assert.deepEqual(paths,['db-1']);
  const next=await check(pair,{baseline:fixture('2.0.0'),cache});
  assert.deepEqual(paths,['db-1','db-2','db-2']);
  assert.equal(next.findings.length,1);
  const fixed=await check(fixture('2.0.0'),{baseline:pair});
  assert.equal(fixed.counts.resolved,1);
  assert.equal(fixed.findings.length,0);
  assert.equal((await check(['{}','{"lockfileVersion":3,"packages":{"":{}}}'],{baseline:pair})).counts.resolved,1);
});

test('a problem that only another package can fix names that package',()=>{
  const report={vulnerabilities:{child:{severity:'high',fixAvailable:{name:'parent',version:'2.9.4'},via:[{url:'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',severity:'high',title:'Demo',nodes:['node_modules/child']}]}}};
  const files=[{dependencies:{parent:'3.0.0'}},{lockfileVersion:3,packages:{'':{dependencies:{parent:'3.0.0'}},'node_modules/parent':{version:'3.0.0',integrity:'p',dependencies:{child:'1.0.0'}},'node_modules/child':{version:'1.0.0',integrity:'c'}}}].map(item=>JSON.stringify(item));
  const [found]=compare([],combine(files,npmAdvisories(report,JSON.parse(files[1]))));
  assert.match(describeFinding(found),/Required by parent@3\.0\.0\nNo fix version reported\nnpm suggests parent@2\.9\.4/);
});
