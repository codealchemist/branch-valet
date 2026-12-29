import test from 'node:test';
import assert from 'node:assert/strict';
import {createInstaller} from '../src/install-check.mjs';

const ENTER='\r',ESC='\x1b',settle=()=>new Promise(resolve=>setImmediate(resolve));
function setup(change={}){
  const did=[],target={folder:'/x/game',repo:'o/game',branch:'topic',base:'main',installed:false,outdated:false};
  const app=createInstaller({menu:change.menu,quit:now=>did.push(now?'quit at once':'quit'),
    inspect:async()=>{did.push('read');if(change.fails)throw Error('Not a project.');return {...target,...change.target};},
    open:url=>did.push('open '+url),
    install:async()=>{did.push('install');if(change.refused)throw Object.assign(Error('GitHub does not let your token add workflow files.'),{workflows:true});return {text:'Ready in PR #5.',url:'https://github.com/o/game/pull/5'};},
    write:async({folder})=>{did.push('write '+folder);return {text:'Wrote them.'};}});
  return {did,app,press:async(...keys)=>{for(const key of keys){app.key(key);await settle();}},text:()=>app.lines(100,30).join('\n')};
}

test('it says what it will do, and only then opens the pull request',async()=>{
  const {did,app,press,text}=setup();
  await app.read();assert.deepEqual(did,['read'],'opening it only reads');
  assert.match(text(),/o\/game · \/x\/game[^]*not in main yet[^]*pushes the branch branch-valet\/release-check[^]*> Create the pull request/);
  await press(ENTER);assert.deepEqual(did,['read','install']);assert.match(text(),/✓ Ready in PR #5\.[^]*pull\/5[^]*> View the pull request on GitHub/);
  await press(ENTER);assert.equal(did.at(-1),'open https://github.com/o/game/pull/5');assert.match(text(),/Opened in the browser/);
});

test('the settings on GitHub and the guide come first, before anything can be chosen',async()=>{
  const guide=/\/docs\/release-check\.md$/,{did,app,press,text}=setup();await app.read();
  const lines=app.lines(100,30),at=lines.findIndex(line=>/You will have to change the GitHub settings/.test(line));
  assert.ok(at>0&&at<lines.findIndex(line=>/not in main yet/.test(line)));assert.match(lines[at+1],guide);
  assert.ok(app.lines(80).every(line=>line.length<=80||line.includes('\x1b')),'nothing is cut');assert.match(app.lines(60).join('\n'),/steps:\s+press m to open the page/);
  await press('m');assert.deepEqual(did.map(item=>item.replace(/https.*docs/,'docs')),['read','open docs/release-check.md'],'it only opens the page');assert.match(text(),/> Create the pull request/);
  await press(ENTER);assert.match(text(),/✓ Ready in PR #5[^]*You will have to change[^]*release-check\.md/);
  const {app:refused,press:keys,text:shown}=setup({refused:true});await refused.read();await keys(ENTER);assert.doesNotMatch(shown(),/You will have to/);
  await keys(ENTER);assert.match(shown(),/✓ Wrote them[^]*release-check\.md/);
});

test('a token without the Workflows permission gets the files in the folder, after another confirmation',async()=>{
  const {did,app,press,text}=setup({refused:true});
  await app.read();await press(ENTER);
  assert.match(text(),/✗ GitHub does not let your token[^]*the branch topic[^]*> Write the two files into \/x\/game instead/);
  assert.deepEqual(did,['read','install']);
  await press(ENTER);assert.equal(did.at(-1),'write /x/game');assert.match(text(),/✓ Wrote them/);
});

test('an installed check offers no change, and an open pull request is named',async()=>{
  const done=setup({target:{installed:true}});await done.app.read();
  assert.match(done.text(),/The check is installed[^]*does not require this check yet[^]*release-check\.md/);assert.doesNotMatch(done.text(),/You will have to/);assert.doesNotMatch(done.text(),/pull request$|Write the two/m);
});

test('an open pull request is shown, and only an old one can be brought up to date',async()=>{
  const url='https://github.com/o/game/pull/9',current=setup({target:{pr:9,url,same:true,behind:false}});await current.app.read();
  assert.match(current.text(),/#9 is already open[^]*nothing to\s+update[^]*pull\/9[^]*> View the pull request on GitHub/);
  assert.doesNotMatch(current.text(),/up to date|Write the two/);
  await current.press(ENTER);assert.deepEqual(current.did,['read','open '+url]);assert.match(current.text(),/Opened in the browser[^]*> View the pull request on GitHub/,'it stays on the screen');
  const behind=setup({target:{pr:9,url,same:true,behind:true}});await behind.app.read();assert.match(behind.text(),/main moved on since[^]*Bring pull request #9 up to date/);
  const old=setup({target:{pr:9,url,same:false,behind:false,outdated:true}});await old.app.read();
  assert.match(old.text(),/#9 is already open, but it has an older version[^]*> View the pull request on GitHub/);
  await old.press('j',ENTER);assert.deepEqual(old.did,['read','install']);
});

test('leaving changes nothing, keys wait while it works, and a failure is shown',async()=>{
  const left=setup();await left.app.read();await left.press(ESC);assert.deepEqual(left.did,['read','quit']);
  const {did,app,text}=setup();await app.read();
  app.key(ENTER);app.key(ENTER);app.key('q');await settle();
  assert.deepEqual(did,['read','install'],'once');
  const bad=setup({fails:true});await bad.app.read();assert.match(bad.text(),/✗ Not a project\.[^]*> Try again/);
  await bad.press(ENTER);assert.deepEqual(bad.did,['read','read']);
  assert.ok(text().split('\n').length<30);
});

test('from the start menu, every way out goes back to it, with the result on the screen until then',async()=>{
  const done=setup({menu:true});await done.app.read();assert.match(done.text(),/Back to the menu[^]*Esc back to the menu/);assert.doesNotMatch(done.text(),/Quit|q quit/);
  await done.press(ENTER);assert.match(done.text(),/✓ Ready in PR #5\.[^]*pull\/5[^]*Back to the menu/);
  await done.press('j',ENTER);assert.deepEqual(done.did,['read','install','quit']);
  const failed=setup({menu:true,fails:true});await failed.app.read();assert.match(failed.text(),/✗ Not a project[^]*Try again[^]*Back to the menu/);
  await failed.press('\x03');assert.equal(failed.did.at(-1),'quit at once');
});
