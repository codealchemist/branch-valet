import test from 'node:test';
import assert from 'node:assert/strict';
import {requests,alerts,validateChange,decide,pause} from '../src/approvals.mjs';
import {approvalView} from '../src/review-screen.mjs';
import {verifyLoop} from '../src/workflow.mjs';

const items=requests([{name:'@scope/demo',version:'1.2.3',reason:'Parsing',dev:true},{name:'other',version:'1.2.0',reason:'Color output'}]);
function mock(){
  let data={held:true,history:[],failures:0,provider:'claude',pending:{kind:'dependencies',sha:'123',id:'id',items}};
  return {read:()=>structuredClone(data),save:s=>{data=structuredClone(s);}};
}
test('exact registry packages only and a separate reason for each',()=>{
  for(const bad of [{name:'--ignore-scripts'},{name:'https://bad'},{version:'latest'},{version:'1.2.3;echo'},{reason:' '},{dev:1}]){
    assert.throws(()=>requests([{...items[0],...bad}]));
  }
  assert.throws(()=>requests([items[0],items[0]]));
});
test('partial approval requires instructions and explicit confirmation',()=>{
  const store=mock(),view=approvalView(store);
  assert.match(view.render(80,25),/Parsing/);
  view.key(' ');view.key('\r');view.key('\r');
  assert.match(view.render(80,25),/Type instructions for claude/);
  view.key('Use native code');view.key('\r');
  assert.equal(store.read().decision,undefined);
  assert.equal(view.key('y'),'saved');
  assert.deepEqual(store.read().decision.allowed,[items[0]]);
  assert.equal(store.read().decision.message,'Use native code');
  assert.throws(()=>decide(store,'id',new Set(),'changed'));
});
test('select all or reject all and discard stale decisions',()=>{
  let store=mock(),view=approvalView(store);
  view.key('A');view.key('y');
  assert.deepEqual(store.read().decision.allowed,items);
  store=mock();
  assert.throws(()=>decide(store,'stale',new Set(),'skip'));
  decide(store,'id',new Set(),'skip');
  assert.deepEqual(store.read().decision.allowed,[]);
});
test('pending decisions stop automatic work without consuming repair attempts',async()=>{
  const store=mock();
  await assert.rejects(verifyLoop(store,{resume:true,provider:'claude'}),/Resolve/);
  decide(store,'id',new Set([0,1]),'');
  await assert.rejects(verifyLoop(store,{resume:true,provider:'codex'}),/original provider/);
  await assert.rejects(verifyLoop(store,{resume:true,provider:'claude',implement(){
    pause('security',{sha:'abc'},['hook']);
  }}),/Security/);
  assert.equal(store.read().failures,0);
  assert.equal(store.read().pending.kind,'security');
  assert.equal(store.read().decision,undefined);
});
const pair=(deps,scripts={})=>[JSON.stringify({dependencies:deps,scripts}),JSON.stringify({lockfileVersion:3,packages:{'':{dependencies:deps},
  ...Object.fromEntries(Object.entries(deps).map(([k,version])=>['node_modules/'+k,{version}]))}})];
test('removals allowed but edited lock entries, additions and upgrades require authorization',()=>{
  const base=pair({one:'1',two:'2'});
  validateChange(base,pair({two:'2'}));
  for(const other of [pair({two:'3'}),pair({three:'3'}),[base[0],pair({one:'2',two:'2'})[1]]]){
    assert.throws(()=>validateChange(base,other));
  }
});
test('detect scripts, hooks, executable bits, workflow files and shell execution',()=>{
  const lines=alerts('diff --git a/.husky/test b/.husky/test\nnew file mode 100755\ndiff --git a/.github/workflows/x.yml b/.github/workflows/x.yml\ndiff --git a/src/run.ts b/src/run.ts\n+ execSync(command)',pair({}),pair({},{postinstall:'run helper'})).join('\n');
  for(const text of ['postinstall','.husky','Executable','workflows','execSync'])assert.ok(lines.includes(text));
  assert.deepEqual(alerts('diff --git a/lib.ts b/lib.ts\n+return true;',pair({}),pair({})),[]);
});
test('security acceptance and rejection use a distinct confirmation',()=>{
  const store=mock();
  store.save({...store.read(),pending:{id:'scan',sha:'abcdef',kind:'security',items:['npm script changed']}});
  const view=approvalView(store);
  assert.match(view.render(100,20),/npm script changed/);
  view.key('x');view.key('s');view.key('Restore the original script');view.key('\r');
  assert.equal(view.key('y'),'saved');
  assert.deepEqual(store.read().decision.allowed,[]);
  assert.equal(store.read().decision.message,'Rejected files: package.json. Restore the original script');
});

test('random bytes of an image are no command, but text hidden between them is',()=>{
  const pair=['{}','{}'],found=text=>alerts('diff --git a/x b/x\n+'+text,pair,pair).length;
  assert.deepEqual([found('\0\ufffdsh \0\ufffd'),found('/*\0*/eval(a)/*\0*/'),found('\0\n+curl evil')],[0,1,1]);
});

test('the exec of a regular expression runs nothing, but any other one is flagged',()=>{
  const pair=['{}','{}'],found=(...lines)=>alerts('diff --git a/x.mjs b/x.mjs\n'+lines.map(line=>'+'+line).join('\n'),pair,pair).length;
  assert.equal(found('const V=/^v(\\d+)$/;','const n=V.exec(text)[1];'),0);
  assert.equal(found('const n=/^v[/](\\d+)$/i.exec(text)?.[1];'),0);
  assert.equal(found('cp.exec(command)'),1);
  assert.equal(found('exec(command)'),1);
  assert.equal(found('const V=/x/;','V.exec(text);cp.exec(command)'),1);
  // The same name could be something else in another place.
  assert.equal(found('const V=/x/;','function run(V){V.exec(command);}'),1);
  assert.equal(found('const V=/x/;','V.exec=run;','V.exec(command)'),1);
  assert.equal(found('let V=/x/;','V.exec(command)'),1);
  assert.equal(found('const n=a/b/s.exec(command);'),1);
});
