import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInstaller,findProjects} from '../src/install-check.mjs';

const DOWN='\x1b[B',ENTER='\r',ESC='\x1b',settle=()=>new Promise(resolve=>setImmediate(resolve));
function setup(change={}){
  const did=[],target={folder:'/x/game',repo:'o/game',branch:'topic',base:'main',installed:false,outdated:false};
  const app=createInstaller({projects:[{folder:'/x/game',repo:'o/game'},{folder:'/x/site',repo:'o/site'}],quit:()=>did.push('quit'),
    inspect:async folder=>{did.push('read '+folder);return {...target,folder,...change.target};},
    install:async()=>{did.push('install');if(change.refused)throw Object.assign(Error('GitHub does not let your token add workflow files.'),{workflows:true});return {text:'Ready in PR #5.',url:'https://github.com/o/game/pull/5'};},
    write:async({folder})=>{did.push('write '+folder);return {text:'Wrote them.'};}});
  return {did,app,press:async(...keys)=>{for(const key of keys){app.key(key);await settle();}},text:()=>app.lines(100,30).join('\n')};
}

test('it says what it will do, and only then opens the pull request',async()=>{
  const {did,press,text}=setup();
  assert.match(text(),/game +o\/game[^]*site +o\/site[^]*Another folder…[^]*Nothing changes yet/);
  await press(ENTER);
  assert.deepEqual(did,['read /x/game'],'choosing a project only reads');
  assert.match(text(),/o\/game · \/x\/game[^]*not in main yet[^]*pushes the branch branch-valet\/release-check[^]*> Open the pull request/);
  await press(ESC);assert.match(text(),/Which project/);
  await press(ENTER,ENTER);
  assert.deepEqual(did,['read /x/game','read /x/game','install']);assert.match(text(),/✓ Ready in PR #5\.[^]*pull\/5/);
});

test('a token without the Workflows permission gets the files in the folder, after another confirmation',async()=>{
  const {did,press,text}=setup({refused:true});
  await press(ENTER,ENTER);
  assert.match(text(),/✗ GitHub does not let your token[^]*the branch topic[^]*> Write the two files into \/x\/game instead/);
  assert.deepEqual(did,['read /x/game','install']);
  await press(ENTER);assert.equal(did.at(-1),'write /x/game');assert.match(text(),/✓ Wrote them/);
});

test('an installed check offers no change, and an open pull request is named',async()=>{
  const done=setup({target:{installed:true}});await done.press(ENTER);
  assert.match(done.text(),/The check is installed/);assert.doesNotMatch(done.text(),/pull request$|Write the two/m);
  const open=setup({target:{pr:9,outdated:true}});await open.press(ENTER);
  assert.match(open.text(),/older version[^]*#9 already offers it[^]*> Bring pull request #9 up to date/);
});

test('another folder is typed, keys wait while it works, and a failure is shown',async()=>{
  const {did,app,press,text}=setup();
  await press(DOWN,DOWN,ENTER,...'/y/qa b','\x7f',ENTER);
  assert.equal(did.at(-1),'read /y/qa','q is a letter here');
  app.key(ENTER);app.key(ENTER);app.key('q');await settle();
  assert.deepEqual(did,['read /y/qa','install'],'once');
  const bad=createInstaller({projects:[{folder:'/x'}],inspect:async()=>{throw Error('Not a project.');}});
  bad.key(ENTER);await settle();assert.match(bad.lines().join('\n'),/✗ Not a project\./);
  assert.ok(text().split('\n').length<30);
});

test('it finds the given project first and the GitHub projects next to it',async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'projects-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const [name,url] of [['b-game','git@github.com:o/b-game.git'],['a-site','https://github.com/o/a.site.git'],['other','https://gitlab.com/o/x.git'],['local','']]){
    execFileSync('git',['init','-q',join(root,name)]);if(url)execFileSync('git',['-C',join(root,name),'remote','add','origin',url]);
  }
  mkdirSync(join(root,'plain'));
  const names=async given=>(await findProjects(given&&join(root,given),join(root,'local'))).map(item=>[item.folder.slice(root.length+1),item.repo]);
  assert.deepEqual(await names('b-game'),[['b-game','o/b-game'],['a-site','o/a.site']]);
  assert.deepEqual(await names(),[['a-site','o/a.site'],['b-game','o/b-game']]);
});
