import test from 'node:test';
import assert from 'node:assert/strict';
import {stripVTControlCharacters as plain} from 'node:util';
import {approved,pendingLabel,pendingText,status} from '../src/approvals.mjs';
import {decisionView} from '../src/divergence-view.mjs';

const finding=(key,type,extra={})=>({key,hash:'h'+key,type,title:type,path:'src/'+key+'.js',line:3,commit:'c'.repeat(40),count:1,preview:'36 characters',allowable:type==='email',context:'const t="•••"',...extra});
function fixture(items=[finding('k','private-key',{published:true}),finding('t','credential'),finding('m','email'),finding('n','email')],tools={}){
  let data={provider:'claude',held:true,pending:{id:'req',kind:'privacy',sha:'abcdef123456',items}};
  const store={read:()=>structuredClone(data),save:value=>{data=structuredClone(value);}};
  const view=decisionView(store,{target:'PR #5',...tools});
  return {store,view,screen:()=>plain(view.render(100,34)),keys:text=>[...text].map(k=>view.key(k)).at(-1)};
}

test('each value has its row, its place and advice, and the policy entry when one can allow it',()=>{
  const {screen,keys}=fixture();
  const text=screen();
  assert.match(text,/Privacy review · PR #5 · abcdef1234 · 4 findings/);
  assert.match(text,/> ○ decide +Private key +src\/k\.js:3/);
  assert.match(text,/already in a published file[\s\S]*revoke/);
  assert.match(text,/git show c{10} -- src\/k\.js/);
  assert.doesNotMatch(text,/privacy\.json/);
  keys('jj');
  assert.match(screen(),/\.branch-valet\/privacy\.json[\s\S]*\{"path":"src\/m\.js","type":"email","reason":/);
});
test('keys and credentials are accepted one by one with their own confirmation',()=>{
  const {store,screen,keys,view}=fixture();
  keys('A');
  assert.match(screen(),/2 left to decide one by one/);
  assert.deepEqual(store.read().pending.marks,{m:'accepted',n:'accepted'});
  keys('s');
  assert.match(screen(),/2 findings still to decide/);
  keys('a');
  assert.match(screen(),/Publish this private key/);
  keys('\r');
  assert.equal(store.read().pending.marks.k,undefined);
  keys('ayay');
  assert.match(screen(),/Everything is decided/);
  keys('s');view.key('\r');
  assert.equal(store.read().decision,undefined);
  assert.equal(keys('sy'),'saved');
  assert.equal(store.read().decision.allowed.length,4);
  assert.ok(approved(store.read()));
});
test('a rejection keeps what was accepted and sends the rest back',()=>{
  const {store,keys,screen,view}=fixture();
  keys('Axxs');
  assert.match(screen(),/not the value/);
  keys('Use a variable');view.key('\r');
  assert.equal(keys('y'),'saved');
  const state=store.read();
  assert.deepEqual(state.decision.allowed.map(item=>item.key),['m','n']);
  assert.equal(state.decision.message,'Use a variable');
  assert.equal(approved(state),false);
});
test('marks survive closing the screen, and a discussion rejects what is open',()=>{
  const {store,keys,view}=fixture(undefined,{discuss:true});
  keys('A');
  assert.equal(view.key('\x1b'),'cancel');
  const again=decisionView(store,{target:'PR #5',discuss:true});
  assert.match(plain(again.render(100,34)),/2 accepted · 0 rejected · 2 to decide/);
  assert.equal(again.key('D'),'discuss');
  assert.equal(store.read().decision.allowed.length,2);
});
test('a privacy pause has its own label in both consoles',()=>{
  const state=fixture().store.read();
  assert.deepEqual([status(state),pendingLabel(state.pending),pendingText(state.pending)],['Privacy [U]','Review findings','4 privacy findings waiting for you']);
});
test('every action stays visible on a small terminal',()=>{
  const {view}=fixture();
  const lines=plain(view.render(60,16)).split('\n');
  assert.equal(lines.length,16);
  for(const label of ['Accept','Reject','Submit','Decide later'])assert.ok(lines.join('\n').includes(label));
});
