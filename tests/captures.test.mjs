import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {inflateSync} from 'node:zlib';
import {consoleWork,createConsole} from '../src/pr-console.mjs';
import {dashboard as s,key,linkedPrs,menuRows} from '../src/dispatcher.mjs';
import {fakePosts} from './fake-check.mjs';
import {runner,skip} from './image-runner.mjs';
import {SIZES,captureRun,capturesOf,png,publishCaptures,removeCaptures,sweepCaptures} from '../src/captures.mjs';

const exec=promisify(execFile),repo='demo/sample',python=process.env.TEST_PYTHON||'python3';
const frames=(value=7)=>[{name:'phone',width:4,height:2,rgb:Buffer.alloc(24,value)}];
function home(t){
  const dir=mkdtempSync(join(tmpdir(),'captures-')),before=process.env.DISPATCH_CAPTURES_DIR;
  process.env.DISPATCH_CAPTURES_DIR=join(dir,'shots');
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_CAPTURES_DIR;else process.env.DISPATCH_CAPTURES_DIR=before;rmSync(dir,{recursive:true,force:true});});
  return join(dir,'shots','demo','sample');
}
const images=dir=>existsSync(dir)?readdirSync(dir).filter(name=>name.endsWith('.png')).sort():[];

test('the image file is written from raw pixels and keeps every one',()=>{
  const rgb=Buffer.from(Array.from({length:5*3*3},(_,i)=>i*37&255)),file=png(rgb,5,3);
  assert.equal(file.subarray(1,4).toString(),'PNG');
  const size=file.readUInt32BE(33),lines=inflateSync(file.subarray(41,41+size)),out=Buffer.alloc(rgb.length);
  for(let y=0;y<3;y++)for(let x=0;x<15;x++)out[y*15+x]=lines[y*16+1+x]+(lines[y*16]===2?out[(y-1)*15+x]:0);
  assert.deepEqual(out,rgb);
  assert.throws(()=>png(rgb.subarray(1),5,3),/wrong size/);
  assert.throws(()=>png(Buffer.concat([rgb,rgb]),5,3),/wrong size/);
});
test('a bad name or a seventh state saves nothing',t=>{
  const root=home(t),run=captureRun(repo,{issue:4});
  for(const name of ['','../x','a b','A','x/y','-a',undefined,'x'.repeat(41)])assert.throws(()=>run.save(name,frames()),/Name the state/);
  assert.equal(existsSync(root),false);
  for(const name of ['a','b','c','d','e','f'])run.save(name,frames());
  assert.throws(()=>run.check('g'),/already 6/);
  run.save('a',frames(9));
  assert.equal(images(join(root,'Issue 4')).length,6);
  for(const bad of ['../..','a/..','a','a/b/c'])assert.throws(()=>captureRun(bad,{issue:4}),/Invalid/);
  assert.throws(()=>captureRun(repo,{issue:'../4'}),/Invalid/);
});
test('a wrong image keeps the captures of the update before',t=>{
  const root=home(t);captureRun(repo,{issue:4}).save('old',frames());
  const next=captureRun(repo,{issue:4});
  assert.throws(()=>next.save('new',[...frames(),{name:'desktop',width:9,height:9,rgb:Buffer.alloc(3)}]),/wrong size/);
  assert.deepEqual(images(join(root,'Issue 4')),['old phone 4x2.png']);
  next.save('new',frames());
  assert.deepEqual(images(join(root,'Issue 4')),['new phone 4x2.png']);
  assert.equal(statSync(join(root,'Issue 4','new phone 4x2.png')).mode&0o777,0o600);
});
test('captures move to the PR and say when the work changed after them',t=>{
  const root=home(t),tree='a'.repeat(40),see=(head,extra={})=>capturesOf(repo,{pr:9,head,...extra});
  assert.equal(see('one'),null);
  captureRun(repo,{issue:4}).save('open',frames(),tree);
  assert.match(see('one',{issue:4}).text,/^1 capture of issue #4 .*not published yet$/);
  publishCaptures(repo,{issue:4,pr:9,sha:'one',tree});
  assert.equal(existsSync(join(root,'Issue 4')),false);
  assert.match(see('one').text,/^1 capture of PR #9 · [^·]+$/);
  assert.match(see('two').text,/work changed after/);
  // An update without captures leaves the old ones, with that note.
  publishCaptures(repo,{issue:4,pr:9,sha:'two',tree});
  assert.match(see('two').text,/work changed after/);
  // One state was taken before the last change. Taking it again solves it.
  const run=captureRun(repo,{issue:4});run.save('open',frames(),'b'.repeat(40));run.save('shut',frames(),tree);
  publishCaptures(repo,{issue:4,pr:9,sha:'three',tree});
  assert.match(see('three').text,/^2 captures.*work changed after/);
  const again=captureRun(repo,{pr:9});again.save('open',frames(),'b'.repeat(40));again.save('open',frames(),tree);
  publishCaptures(repo,{pr:9,sha:'four',tree});
  assert.doesNotMatch(see('four').text,/changed/);
});
test('files of yours in the folder are never deleted',t=>{
  const root=home(t),dir=join(root,'PR 9');
  captureRun(repo,{pr:9}).save('open',frames());writeFileSync(join(dir,'notes.txt'),'mine');writeFileSync(join(dir,'Mine.png'),'mine');
  captureRun(repo,{issue:4}).save('new',frames());publishCaptures(repo,{issue:4,pr:9,sha:'x',tree:''});
  assert.deepEqual(readdirSync(dir).sort(),['.captures.json','Mine.png','new phone 4x2.png','notes.txt']);
  assert.equal(existsSync(join(root,'Issue 4')),false);
  removeCaptures(dir);
  assert.deepEqual(readdirSync(dir).sort(),['Mine.png','notes.txt']);
});
test('captures go away with the merge or after 7 days, also those of other repositories',async t=>{
  const root=home(t);
  for(const pr of [1,2,3])captureRun(repo,{pr}).save('open',frames());
  captureRun(repo,{issue:4}).save('open',frames());captureRun('demo/other',{pr:5}).save('open',frames());
  mkdirSync(join(root,'PR 8'));writeFileSync(join(root,'PR 8','mine.txt'),'');
  const asked=[],github=async args=>{asked.push(args[0]+args[2]);return JSON.stringify({state:{1:'MERGED',2:'CLOSED'}[args[2]]||'OPEN'});};
  await sweepCaptures(repo,{github});
  assert.deepEqual(readdirSync(root).sort(),['Issue 4','PR 3','PR 8']);
  assert.deepEqual(asked.sort(),['issue4','pr1','pr2','pr3']);
  await assert.rejects(sweepCaptures(repo,{github:async()=>{throw Error('offline');},now:Date.now()+8*86400000}).then(()=>{throw Error('done');}),/done/);
  assert.deepEqual(readdirSync(root),['PR 8']);
  assert.equal(existsSync(join(root,'..','other','PR 5')),false);
});

// A docker that answers like the relay and the test browser.
async function session(t,{options={},requests,short=false}){
  const dir=mkdtempSync(join(tmpdir(),'capture-session-')),bin=join(dir,'bin'),work=join(dir,'work');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));mkdirSync(bin);mkdirSync(work);
  await exec('git',['init','-q',work]);writeFileSync(join(work,'a.txt'),'one');await exec('git',['-C',work,'add','a.txt']);writeFileSync(join(work,'a.txt'),'two');writeFileSync(join(work,'b.txt'),'new');
  writeFileSync(join(bin,'docker'),`#!/usr/bin/env ${python}
import base64, json, os, subprocess, sys
args=sys.argv[1:]; text=' '.join(args)
open(${JSON.stringify(join(dir,'calls'))},'a').write(text[-160:].replace('\\n',' ')+'\\n')
if '--relay' in args:
    for request in json.loads(${JSON.stringify(JSON.stringify(requests))}):
        print(json.dumps(request),flush=True)
        open(${JSON.stringify(join(dir,'answers'))},'a').write(sys.stdin.readline())
    open(${JSON.stringify(join(dir,'done'))},'w').close(); sys.stdin.read()
elif args[0]=='inspect': print('10.0.0.2')
elif args[:2]==['exec','-w'] and args[2]==${JSON.stringify(work)}:
    sys.exit(subprocess.run(args[4:],cwd=args[2]).returncode)
elif args[0]=='exec' and '-e' in args and args[-1].startswith('['):
    request=json.loads(args[-1])
    if request[0]=='frame': print(json.dumps({'frame':base64.b64encode(bytes(request[1]*request[2]*3${short?'-3':''})).decode()}))
    else: print(json.dumps({'url':'http://app'}))
elif args[:2]==['exec','-i']: sys.stdin.buffer.read()
`);
  chmodSync(join(bin,'docker'),0o755);
  const code=`import {browserSession} from ${JSON.stringify(new URL('../src/browser-session.mjs',import.meta.url).href)};
import {captureRun} from ${JSON.stringify(new URL('../src/captures.mjs',import.meta.url).href)};import {existsSync} from 'node:fs';
const end=browserSession('branch-valet-agent-codex',${JSON.stringify(work)},'00000000-0000-4000-8000-0000000000aa',${JSON.stringify(options)}.review?{review:true}:{captures:captureRun('demo/sample',{issue:4})},{schedule:(kind,options,run)=>run({})});
while(!existsSync(${JSON.stringify(join(dir,'done'))}))await new Promise(done=>setTimeout(done,30));await end();`;
  writeFileSync(join(dir,'owner.mjs'),code);
  await exec(process.execPath,[join(dir,'owner.mjs')],{timeout:60000,env:{...process.env,HOME:dir,DISPATCH_STATE_DIR:join(dir,'state'),DISPATCH_CAPTURES_DIR:join(dir,'shots'),PATH:bin+':'+process.env.PATH}});
  const folder=join(dir,'shots/demo/sample/Issue 4');
  return {folder,work,answers:readFileSync(join(dir,'answers'),'utf8').trim().split('\n').map(line=>JSON.parse(line)),calls:readFileSync(join(dir,'calls'),'utf8')};
}
test('capture saves every size on the host and gives the agent only names',async t=>{
  const {folder,work,answers,calls}=await session(t,{requests:[['open'],['capture','door-open'],['capture','../x']]});
  const names=SIZES.map(({name,width,height})=>'door-open '+name+' '+width+'x'+height+'.png');
  assert.deepEqual(answers[1],{captured:names});assert.match(answers[2].error,/Name the state/);
  assert.deepEqual(images(folder),[...names].sort());
  assert.match(calls,/\["frame",844,390,true\]/);assert.match(calls,/\["frame",1366,768,false\]/);assert.match(calls,/\["restore"\]/);
  // The tree is the one of the files, and the agent's own index is untouched.
  assert.equal((await exec('git',['-C',work,'status','--porcelain'])).stdout,'AM a.txt\n?? b.txt\n');
  await exec('git',['-C',work,'add','-A']);
  assert.deepEqual(JSON.parse(readFileSync(join(folder,'.captures.json'),'utf8')).trees,[(await exec('git',['-C',work,'write-tree'])).stdout.trim()]);
});
test('an image of the wrong size is refused, and the browser goes back to its size',async t=>{
  const {folder,answers,calls}=await session(t,{requests:[['open'],['capture','door-open']],short:true});
  assert.match(answers[1].error,/wrong size/);assert.equal(existsSync(folder),false);assert.match(calls,/\["restore"\]/);
});
test('a review cannot capture, and no agent can send the internal commands',async t=>{
  const {answers,calls}=await session(t,{options:{review:true},requests:[['capture','x'],['frame',10,10],['restore']]});
  assert.match(answers[0].error,/turns that change the work/);
  assert.match(answers[1].error,/Unknown browser command/);assert.match(answers[2].error,/Unknown browser command/);
  assert.doesNotMatch(calls,/^run /m);
});

// Records what the console opens instead of opening it.
function opener(t){
  const dir=mkdtempSync(join(tmpdir(),'opener-')),path=process.env.PATH,log=join(dir,'log');
  for(const name of ['open','xdg-open']){writeFileSync(join(dir,name),'#!/bin/sh\necho "$1" >> "'+log+'"\n');chmodSync(join(dir,name),0o755);}
  process.env.PATH=dir+':'+path;
  t.after(()=>{process.env.PATH=path;rmSync(dir,{recursive:true,force:true});});
  return async()=>{for(let i=0;i<100&&!existsSync(log);i++)await new Promise(done=>setTimeout(done,20));return readFileSync(log,'utf8').trim();};
}
test('S in the issue list opens the folder, and deletes only after y',async t=>{
  const root=home(t),opened=opener(t),dir=join(root,'PR 36');
  t.after(()=>{linkedPrs().set([]);s.issues=[];key('\x1b');});
  Object.assign(s,{repo,menuMode:'main',sel:0,issues:[{number:4,title:'x',labels:['status:in-review','agent:codex'].map(name=>({name}))}]});s.runners.clear();
  linkedPrs().set([{number:36,headRefName:'agent/issue-4',headRefOid:'one',reviews:[]}]);
  const button=()=>menuRows().flat().find(item=>item.shortcut==='S');
  assert.equal(button(),undefined);
  captureRun(repo,{pr:36}).save('open',frames());
  assert.equal(button().label,'Captures');
  key('S');assert.match(s.confirm.title,/^1 capture of PR #36/);key('o');assert.equal(await opened(),dir);
  key('S');key('d');assert.match(s.confirm.title,/^Delete the 1 capture/);assert.ok(existsSync(dir));
  key('\x1b');assert.ok(existsSync(dir));
  key('S');key('d');key('y');assert.equal(existsSync(dir),false);assert.equal(button(),undefined);
});
test('S in the PR list opens the folder, and deletes only after y',async t=>{
  const root=home(t),opened=opener(t),dir=join(root,'PR 9');
  const pr={number:9,title:'PR',url:'https://example.invalid/9',state:'OPEN',repo,labels:[],owners:['codex'],headRefOid:'one',baseRefOid:'base',headRefName:'topic',baseRefName:'main',mergeable:'MERGEABLE',reviewRequests:[],closingIssuesReferences:[],statusCheckRollup:[],files:[],reviews:[]};
  const app=createConsole({repo,work:consoleWork(),posts:fakePosts(repo),paint(){},quit(){},open(){},git:{list:async()=>[pr],view:async()=>pr}});
  await app.refresh();
  const frame=()=>app.render(150,45).replace(/\x1b\[[0-9;]*m/g,'');
  assert.doesNotMatch(frame(),/Captures/);
  captureRun(repo,{pr:9}).save('open',frames());
  assert.match(frame(),/\[S\] Captures/);
  app.key('S');assert.match(frame(),/1 capture of PR #9/);app.key('o');assert.equal(await opened(),dir);
  app.key('S');app.key('d');assert.ok(existsSync(dir));app.key('y');
  assert.equal(existsSync(dir),false);assert.doesNotMatch(frame(),/\[S\]/);
});
test('publishing an issue moves its captures to the new PR',{skip},async t=>{
  home(t);
  const w=await runner(t,`echo done > feature.txt; git checkout -q agent/issue-7 2>/dev/null || :; git add -A; git commit -qm feature; echo "Did it." > .git/dispatcher-ready\n`);
  const run=captureRun('o/r',{issue:7});run.save('open',frames(),'c'.repeat(40));
  await w.run();
  assert.deepEqual(await w.published(),['feature.txt']);
  assert.equal(capturesOf('o/r',{issue:7}),null);
  assert.match(capturesOf('o/r',{pr:5}).text,/PR #5.*work changed after/);
});
