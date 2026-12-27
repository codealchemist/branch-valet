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

const settle=()=>new Promise(resolve=>setImmediate(resolve));
const patch=value=>['diff --git a/src/m.js b/src/m.js','--- a/src/m.js','+++ b/src/m.js','@@ -1,3 +1,30 @@',' first',
  ...Array.from({length:27},(_,i)=>i===16?'+owner '+value:'+line '+(i+2)),' last',' end'].join('\n');
test('a finding shows the lines around it, and v opens the whole diff there',async()=>{
  const asked=[],email=finding('m','email',{line:18});
  const {screen,keys,view}=fixture([email],{loadFinding:async(item,options)=>{asked.push([item.key,options]);return patch(options.reveal?'ana@acme.dev':'[masked]');}});
  assert.match(screen(),/Loading diff/);assert.equal(view.running(),true);
  await settle();
  const near=screen();
  assert.equal(view.running(),false);
  assert.match(near,/18⚑\+ owner \[masked\]/);
  assert.match(near,/line 14/);assert.doesNotMatch(near,/\+ line 12\b|git show/);
  keys('v');
  assert.match(plain(view.render(100,16)),/Privacy review › Diff[\s\S]*Esc/);
  assert.match(plain(view.render(100,16)),/18⚑\+ owner/);
  view.key('\x1b[H');
  assert.match(plain(view.render(100,16)),/first/);
  view.key('\x1b');
  assert.match(screen(),/○ decide +Email address/);
  assert.deepEqual(asked,[['m',{reveal:false}]]);
});
test('e shows personal data until the finding changes, and never a key',async()=>{
  const items=[finding('k','private-key'),finding('m','email',{line:18}),finding('n','email',{line:18})],asked=[];
  const {store,screen,keys}=fixture(items,{loadFinding:async(item,{reveal})=>{asked.push([item.key,reveal]);return patch(reveal?'ana@acme.dev':'[masked]');}});
  assert.doesNotMatch(screen(),/Show value/);
  keys('e');screen();await settle();
  keys('j');screen();await settle();
  assert.match(screen(),/Show value/);assert.doesNotMatch(screen(),/ana@acme/);
  keys('e');screen();await settle();
  assert.match(screen(),/personal data is visible[\s\S]*ana@acme\.dev/);assert.match(screen(),/Hide value/);
  keys('jk');
  assert.doesNotMatch(screen(),/ana@acme/);
  assert.deepEqual(asked.filter(([,reveal])=>reveal),[['m',true]]);
  assert.doesNotMatch(JSON.stringify(store.read()),/ana@acme/);
});
test('an image opens among the images of the push, and a failure is explained',async()=>{
  const file=(key,path)=>finding(key,'file',{path,line:undefined,context:undefined,preview:''}),opened=[];
  const {screen,keys}=fixture([file('a','one.png'),file('b','data.zip'),file('c','two.jpg')],{loadFinding:assert.fail,
    showImages:async(items,start)=>{opened.push([items.map(item=>item.path),start]);throw Error('Terminal already in use.');}});
  assert.match(screen(),/View image/);
  keys('j');assert.doesNotMatch(screen(),/View image|View diff/);assert.match(screen(),/git show/);
  keys('j');assert.equal(keys('v'),undefined);await settle();
  assert.deepEqual(opened,[[['one.png','two.jpg'],1]]);
  assert.match(screen(),/Could not open the image\. Terminal already in use/);
});
test('a capture says where it goes, and leaving it out sends nothing back',()=>{
  const capture=(key,extra)=>finding(key,'image',{path:key+'.webp',capture:'f'.repeat(64),line:undefined,commit:undefined,context:'The door is open',preview:'',...extra});
  const {store,screen,keys,view}=fixture([capture('a'),capture('b')],{showImages:async()=>{},discuss:true});
  assert.match(screen(),/New image to look at/);
  assert.match(screen(),/The door is open[\s\S]*uploaded to GitHub with the text of\s+the pull request/);
  assert.match(screen(),/View image/);assert.match(screen(),/Leave out/);
  keys('D');assert.match(screen(),/Only captures are left/);
  assert.equal(store.read().pending.marks,undefined);
  keys('xas');
  assert.match(screen(),/Rejected captures are left out/);assert.doesNotMatch(screen(),/goes back to|Instructions/);
  assert.equal(view.key('y'),'saved');
  assert.ok(approved(store.read()));
});
test('a discussion about something else asks about the undecided captures again',()=>{
  const {store,keys}=fixture([finding('m','email'),finding('c','image',{path:'c.webp',capture:'f'.repeat(64),commit:undefined})],{discuss:true});
  assert.equal(keys('xD'),'discuss');
  assert.deepEqual(store.read().captureChoices,{});
  assert.equal(approved(store.read()),false);
});
