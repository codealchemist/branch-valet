import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {approved,decide} from '../src/approvals.mjs';
import {documentImages,imageRequest} from '../src/doc-images.mjs';
import {decisions} from '../src/duet-actions.mjs';
import {publishPr} from '../src/pr-github.mjs';
import {captionTexts,captureFinding,collectCaptures,readCapture} from '../src/pr-captures.mjs';
import {inspectFiles,parsePolicy} from '../src/privacy.mjs';
import {workflow} from '../src/workflow.mjs';
import {exec,folder,identity,runner,skip} from './image-runner.mjs';

const git=dir=>async(...args)=>(await exec('git',['-C',dir,...identity,...args])).stdout.trim();
// Stands for the checkout of the agent.
const checkout=(t,files)=>{
  const root=folder(t),dir=join(root,'.git/dispatcher-captures'),store=workflow('o/r',1,false,join(root,'state')),notices=[];
  mkdirSync(dir,{recursive:true});
  for(const [name,text] of Object.entries(files))writeFileSync(join(dir,name),text);
  const read=async(command,...args)=>(await exec(command,args,{cwd:root,encoding:'buffer'})).stdout;
  return {dir,store,notices,collect:options=>collectCaptures({read,store,encode:async bytes=>Buffer.concat([Buffer.from('small '),bytes]),notice:text=>notices.push(text),...options})};
};

test('at most two captures are taken, as copies on the host with a plain caption',async t=>{
  const w=checkout(t,{'b.webp':'B','b.txt':'The door ](https://x.example) is\nopen `now`','a-first.png':'A','c.webp':'C','notes.md':'x'});
  const found=await w.collect();
  assert.deepEqual(found.map(({name,caption})=>[name,caption]),[['a-first.png','a first'],['b.webp','The door (https://x.example) is open now']]);
  assert.match(w.notices.join(' '),/1 of the files .* left out\. The agent left 3 captures\. Only the first 2/);
  assert.equal(String(await readCapture(w.store,found[0].id)),'small A');
  await w.collect({encode:()=>assert.fail('encoded again')});
  await assert.rejects(async()=>readCapture(w.store,'../../state'),/Invalid capture/);
});
test('captures that cannot be read never stop the work',async t=>{
  const w=checkout(t,{'a.webp':'A','b.webp':'B'});
  const found=await w.collect({encode:async bytes=>{if(String(bytes)==='A')throw Error('It could not be read as an image.');return bytes;}});
  assert.deepEqual(found.map(item=>item.name),['b.webp']);
  assert.match(w.notices[0],/a\.webp is left out\. It could not be read/);
  assert.deepEqual(await w.collect({read:async()=>{throw Error('No such container');}}),[]);
});
test('a rejected capture is left out without sending the work back',t=>{
  const store=workflow('o/r',1,false,folder(t)),shots=['a','b'].map(id=>({id:id.repeat(64),name:id+'.webp',caption:'Shows '+id})),items=shots.map(captureFinding);
  store.save({held:true,provider:'claude',captures:{sha:'x',items:shots},pending:{id:'p',kind:'privacy',sha:'x'.repeat(40),items}});
  assert.equal(captionTexts(store.read(),'x')[0].text,'Shows a\nShows b');
  decide(store,'p',new Set([1]),'');
  const state=store.read();
  assert.ok(approved(state));
  assert.deepEqual(Object.values(state.captureChoices),['left out','accepted']);
  assert.equal(captionTexts(state,'x')[0].text,'Shows b');
  assert.deepEqual(captionTexts(state,'other'),[]);
  assert.equal(captureFinding({...shots[0],caption:'Mail ana@acme.dev'}).context,undefined);
});
test('Duet can leave a capture out, but only the console accepts one',t=>{
  const store=workflow('o/r',1,false,folder(t));
  store.save({held:true,provider:'claude',pending:{id:'p',kind:'privacy',sha:'x'.repeat(40),items:[captureFinding({id:'a'.repeat(64),name:'a.webp',caption:'Door'})]}});
  const list=decisions('o/r',{on:'issue',number:1,store,saved:()=>'done'}),reject=list.find(item=>item.action==='reject');
  assert.match(list.find(item=>item.console).console,/looked at first/);
  assert.ok(reject,JSON.stringify(list));
  assert.doesNotMatch(reject.line,/resumes to fix/);
  reject.run();
  assert.ok(approved(store.read()));
});
test('a new image has its own label, and earlier acceptances of files still count',async()=>{
  const image={path:'docs/a.png',commit:'c',id:'1',buffer:Buffer.from('\0png'),before:[]},scan=async()=>[];
  const [found]=await inspectFiles([image],{scan});
  assert.equal(found.type,'image');
  const [document]=await inspectFiles([{...image,path:'a.zip'}],{scan});
  assert.equal(document.type,'file');
  const policy=type=>parsePolicy(JSON.stringify({allow:[{path:'docs/**',type,reason:'r'}]}));
  for(const type of ['file','image'])assert.deepEqual(await inspectFiles([image],{scan,policy:policy(type)}),[]);
});
test('new captures in the commits belong to the pull request, documentation images do not',async t=>{
  const dir=folder(t),run=git(dir),put=(path,text)=>{mkdirSync(join(dir,path,'..'),{recursive:true});writeFileSync(join(dir,path),text);};
  await run('init','-q');put('docs/captures/old.png','0');await run('add','.');await run('commit','-qm','a');const base=await run('rev-parse','HEAD');
  put('docs/captures/old.png','changed');put('docs/captures/92/one.webp','1');put('docs/captures/92/README.md','![x](one.webp)');
  put('docs/captures/guide.webp','2');put('docs/guide.md','![x](captures/guide.webp)');put('docs/plan.png','3');put('public/screenshots/wide.png','4');
  await run('add','.');await run('commit','-qm','b');
  const sha=await run('rev-parse','HEAD'),found=await documentImages({git:run,sha,published:[base]});
  assert.deepEqual(found.captures,['docs/captures/92/one.webp']);
  assert.deepEqual(found.images.map(item=>item.path).sort(),['docs/captures/guide.webp','docs/captures/old.png','docs/plan.png']);
  const request=imageRequest(sha,{heavy:[],captures:found.captures},base);
  assert.match(request,/at most the 2 .*even if the task asks for more/);
  assert.match(request,/\.git\/dispatcher-captures\/NAME\.webp/);
  assert.doesNotMatch(request,/more space/);
});
test('GitHub gets the text also when the captures cannot be uploaded',async()=>{
  const captures={cwd:'/x',args:['--attach','./a.webp#Door']},pr={repo:'o/r',issue:'1',title:'T',branch:'b',base:'main',body:'Summary',captures};
  const go=async(extra,answer)=>{const calls=[],note=await publishPr(async(args,options)=>{calls.push([args.slice(0,3).join(' '),args.includes('--attach'),options?.cwd]);return answer(args)??'https://github.com/o/r/pull/7\n';},{...pr,...extra});return {calls,note};};
  const fail=text=>args=>{if(args.includes('--attach'))throw Error(text);};
  assert.deepEqual(await go({},()=>undefined),{note:'',calls:[['pr create -R',false,undefined],['pr edit 7',true,'/x']]});
  assert.match((await go({},fail('HTTP 403'))).note,/not uploaded.*HTTP 403/);
  const old=await go({existing:7},fail('unknown flag: --attach'));
  assert.match(old.note,/2\.99 or later/);
  assert.deepEqual(old.calls.slice(1),[['pr comment 7',true,'/x'],['pr comment 7',false,undefined]]);
  const part=await go({existing:7},fail('b.webp failed https://github.com/o/r/pull/7#issuecomment-99'));
  assert.equal(part.calls.length,2,'the comment is already there');
  assert.ok(part.note);
});

const LEAVE='mkdir -p .git/dispatcher-captures; for name in a b; do image-optimize "$SHOT" .git/dispatcher-captures/$name.webp; echo "Shot $name" > .git/dispatcher-captures/$name.txt; echo $name >> .git/dispatcher-captures/$name.webp; done; ';
const WORK='echo x > code.js; git add .; git commit -qm work; echo "Did the work." > .git/dispatcher-ready\n';
const decided=async(w,choose)=>{
  await assert.rejects(w.run());
  const {pending}=w.store.read();
  assert.equal(pending?.kind,'privacy');
  decide(w.store,pending.id,new Set([...pending.items.keys()].filter(choose)),'');
  const {stderr}=await w.run();
  return {pending,stderr};
};
test('accepted captures go with the text of the pull request and never in the repository',{skip},async t=>{
  const w=await runner(t,LEAVE+WORK),{pending}=await decided(w,i=>i===1);
  assert.deepEqual(pending.items.map(item=>[item.path,item.type,item.context]),[['a.webp','image','Shot a'],['b.webp','image','Shot b']]);
  assert.equal(w.prompts().length,1,'a capture that is left out needs no turn');
  assert.deepEqual(await w.published(),['code.js']);
  const [create,edit]=w.calls();
  assert.doesNotMatch(create,/--attach/);
  assert.match(edit,/^pr edit 12 -R o\/r --attach \.\/[a-f0-9]{64}\.webp#Shot b$/);
  assert.equal(readdirSync(join(w.root,'uploaded')).length,1);
  assert.ok(!existsSync(join(w.root,'work/.git/dispatcher-captures')));
  assert.ok(!existsSync(join(w.store.dir,'captures')));
  assert.equal(w.state().stage,'Published');
});
test('a later update has its captures in the comment, and an old GitHub CLI only loses them',{skip},async t=>{
  const w=await runner(t,LEAVE+WORK,{existing:5,upload:'echo "unknown flag: --attach" >&2; exit 1'}),{stderr}=await decided(w,()=>true);
  assert.deepEqual(w.calls().map(line=>[line.slice(0,12),/--attach/.test(line)]).slice(1),[['pr comment 5',true],['pr comment 5',false]]);
  assert.match(stderr,/2\.99 or later/);
  assert.equal(w.state().stage,'Published');
  assert.ok(w.state().events.some(event=>event.name==='Captures were not uploaded'));
});
test('captures in the commits go back to the agent',{skip},async t=>{
  const w=await runner(t,`case "$5" in
  *"captures for the pull request"*) git reset -q --soft $BASE; git rm -rqf docs/captures; ${LEAVE} ${WORK.trim()};;
  *) mkdir -p docs/captures; for n in 1 2 3; do cp "$SHOT" docs/captures/$n.png; done; ${WORK.trim()};;
esac
`);
  await decided(w,()=>true);
  assert.equal(w.prompts().length,2);
  assert.match(w.prompts()[1],/"docs\/captures\/1\.png", "docs\/captures\/2\.png", "docs\/captures\/3\.png"/);
  assert.deepEqual(await w.published(),['code.js']);
  assert.equal((w.calls()[1].match(/--attach/g)||[]).length,2);
  assert.equal(w.state().failures,0);
});
