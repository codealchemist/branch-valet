import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {contents,createRunnerInstaller,install} from '../src/install-live-test.mjs';
import {defaultLauncher,launchModes,templateLauncher} from '../src/docker-runner/launcher.mjs';
import {projectFiles} from '../src/docker-runner/project-files.mjs';
import {createInteractiveMenu} from '../src/docker-runner/interactive-menu.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('the installed launcher runs its copied runner without BranchValet',()=>{
  assert.match(contents,/docker-runner\/runner\.mjs/);
  assert.doesNotMatch(contents,/branch-valet -C|npx --yes|\/Users\/[^\n]*branch-valet\/src\/cli\.mjs/);
});

test('reinstalling replaces the previous checkout-bound launcher',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'docker-runner-'));t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const dir=join(folder,'.branch-valet');mkdirSync(dir,{recursive:true});
  const old=["#!/bin/sh",'set -eu','repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)',"if [ -f '/Users/bert/dev/branch-valet/src/cli.mjs' ]; then","  exec node '/Users/bert/dev/branch-valet/src/cli.mjs' -C \"$repo\" live-test \"$@\"",'fi','if command -v branch-valet >/dev/null 2>&1; then','  exec branch-valet -C "$repo" live-test "$@"','fi',"echo 'BranchValet is no longer at its installed path and its command is not in PATH.' >&2",'exit 127',''].join('\n');
  writeFileSync(join(dir,'run-in-docker.sh'),old);
  const result=await install(folder);
  assert.equal(result.already,false);assert.equal(readFileSync(join(dir,'run-in-docker.sh'),'utf8'),contents);
});

test('the Docker runner installer confirms before installing',async()=>{
  const calls=[],app=createRunnerInstaller({folder:'/x/game',runModes:['dev','prod'],write:async()=>{calls.push('install');return {already:false};},quit:now=>calls.push(now?'interrupt':'back')});
  assert.match(app.lines(100).join('\n'),/> Run the app in Docker[^]*Install the Docker runner[^]*Back to the menu/);
  app.key('\x1b[B');assert.match(app.lines(100).join('\n'),/  Run the app in Docker[^]*> Install the Docker runner[^]*Back to the menu/);
  app.key('\r');
  assert.deepEqual(calls,[]);assert.match(app.lines(100).join('\n'),/> Confirm install[^]*Go back/);
  app.key('\r');await tick();
  assert.deepEqual(calls,['install']);assert.match(app.lines(100).join('\n'),/Installed: \.branch-valet\/run-in-docker\.sh[^]*From the repository root, run: \.\/\.branch-valet\/run-in-docker\.sh[^]*Back to the menu/);
  app.key('\r');assert.equal(calls.at(-1),'back');
});

test('the installer infers a launch script only for recognized Node commands',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'docker-runner-'));t.after(()=>rmSync(folder,{recursive:true,force:true}));
  writeFileSync(join(folder,'package.json'),JSON.stringify({scripts:{dev:'vite --open'}}));
  await install(folder);
  assert.match(readFileSync(join(folder,'docker-run.sh'),'utf8'),/npm run dev -- --host 0\.0\.0\.0 --port 4173/);
  assert.match(defaultLauncher({scripts:{dev:'next dev'}}),/--hostname 0\.0\.0\.0/);
  assert.equal(defaultLauncher({scripts:{dev:'concurrently "vite" "api"'}}),null);
  assert.deepEqual(launchModes({scripts:{dev:'vite',build:'vite build',preview:'vite preview'}}),['dev','prod']);
  assert.match(templateLauncher,/Edit docker-run\.sh/);
});

test('the installer preserves a project-owned docker-run.sh',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'docker-runner-'));t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const custom='#!/bin/sh\nexec node server.mjs\n';writeFileSync(join(folder,'docker-run.sh'),custom);
  await install(folder);
  assert.equal(readFileSync(join(folder,'docker-run.sh'),'utf8'),custom);
});

test('reinstalling refreshes runner internals without changing the project launcher',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'docker-runner-'));t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const custom='#!/bin/sh\nexec node server.mjs\n';writeFileSync(join(folder,'docker-run.sh'),custom);
  await install(folder);writeFileSync(join(folder,'.branch-valet/docker-runner/project-files.mjs'),'older generated filter');
  const result=await install(folder);
  assert.equal(result.already,false);assert.equal(readFileSync(join(folder,'docker-run.sh'),'utf8'),custom);
  assert.match(readFileSync(join(folder,'.branch-valet/docker-runner/project-files.mjs'),'utf8'),/\.DS_Store/);
});

test('the installer refuses a symlinked BranchValet directory',async t=>{
  const root=mkdtempSync(join(tmpdir(),'docker-runner-')),folder=join(root,'project'),outside=join(root,'outside');
  t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(folder);mkdirSync(outside);symlinkSync(outside,join(folder,'.branch-valet'));
  await assert.rejects(install(folder),/must be a real directory/);
  assert.deepEqual(readdirSync(outside),[]);
});

test('project copying excludes macOS resource-fork metadata',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'docker-runner-'));t.after(()=>rmSync(folder,{recursive:true,force:true}));
  writeFileSync(join(folder,'welcome.jpg'),'image');writeFileSync(join(folder,'._welcome.jpg'),'fork');
  writeFileSync(join(folder,'.DS_Store'),'metadata');mkdirSync(join(folder,'__MACOSX'));
  writeFileSync(join(folder,'__MACOSX','._welcome.jpg'),'fork');
  assert.deepEqual(await projectFiles(folder,['welcome.jpg','._welcome.jpg','.DS_Store','__MACOSX/._welcome.jpg']),['welcome.jpg']);
});

test('Node projects can install an npm script for the launcher',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'docker-runner-'));t.after(()=>rmSync(folder,{recursive:true,force:true}));
  writeFileSync(join(folder,'package.json'),'{\n  "name": "game",\n  "scripts": {\n    "test": "node --test"\n  }\n}\n');
  const result=await install(folder,{npmScript:true}),manifest=JSON.parse(readFileSync(join(folder,'package.json'),'utf8'));
  assert.equal(manifest.scripts.test,'node --test');assert.equal(manifest.scripts['docker:run'],'./.branch-valet/run-in-docker.sh');
  assert.ok(statSync(join(folder,'.branch-valet/run-in-docker.sh')).mode&0o100,'launcher is executable');
  assert.match(readFileSync(join(folder,'.branch-valet/docker-runner/runner.mjs'),'utf8'),/Standalone disposable app runner/);
  assert.match(readFileSync(join(folder,'.branch-valet/docker-runner/Dockerfile'),'utf8'),/node:26-bookworm-slim/);
  assert.equal(result.already,false);assert.equal(result.npmAlready,false);
  const again=await install(folder,{npmScript:true});assert.equal(again.already,true);assert.equal(again.npmAlready,true);
});

test('the Node project choice adds the npm command and then explains how to run it',async()=>{
  const writes=[],app=createRunnerInstaller({folder:'/x/game',nodeProject:true,write:async(...args)=>{writes.push(args);return {already:false};}});
  assert.match(app.lines().join('\n'),/Install it and add npm run docker:run/);
  app.key('\x1b[B');app.key('\x1b[B');app.key('\r');
  assert.deepEqual(writes,[]);assert.match(app.lines().join('\n'),/keep or create docker-run\.sh[^]*add scripts\.docker:run/);
  app.key('\r');await tick();
  assert.deepEqual(writes,[["/x/game",{npmScript:true}]]);assert.match(app.lines().join('\n'),/npm run docker:run/);
});

test('the Docker runner view can start the app without installing the project runner',async()=>{
  const runs=[],app=createRunnerInstaller({folder:'/x/game',runModes:['dev','prod'],runApp:async mode=>{runs.push(mode);}});
  app.key('\r');await tick();
  assert.deepEqual(runs,[]);assert.match(app.lines().join('\n'),/> Run in development mode[^]*Run in production mode/);
  app.key('\x1b[B');app.key('\r');await tick();
  assert.deepEqual(runs,['prod']);assert.match(app.lines().join('\n'),/> Run the app in Docker/);
});

test('failed app launch keeps its logs until a key returns to the runner menu',async()=>{
  const app=createRunnerInstaller({folder:'/x/game',runModes:['dev'],runApp:async()=>{throw Error('licensed-assets: Unlicensed asset public/._image.jpg');}});
  app.key('\r');app.key('\r');await tick();
  assert.match(app.lines().join('\n'),/Unlicensed asset public\/\._image\.jpg/);
  assert.match(app.lines().join('\n'),/Press any key to return to the Docker runner menu/);
  app.key('x');assert.match(app.lines().join('\n'),/> Run the app in Docker/);
});

test('the running app menu can leave the logs view and stop the runner',async()=>{
  let stops=0,reopens=0;const menu=createInteractiveMenu({url:'http://127.0.0.1:4000',browser:'Chromium',log:async()=>'server output',reopen:async()=>{reopens++;},stop:async()=>{stops++;}});
  const initial=menu.lines().join('\n');assert.match(initial,/BranchValet · Docker runner/);assert.match(initial,/> Reopen browser/);
  await menu.key('r');assert.equal(reopens,1);assert.equal(stops,0);
  await menu.key('l');assert.match(menu.lines().join('\n'),/server output[^]*b \/ Esc back/);
  await menu.key('b');assert.match(menu.lines().join('\n'),/> Show app logs/);
  await menu.key('\x1b[B');assert.match(menu.lines().join('\n'),/> Stop Docker runner/);
  assert.equal(await menu.key('\r'),true);assert.equal(stops,1);
});

test('a failed install can be retried or left for the menu',async()=>{
  let tries=0;const calls=[],app=createRunnerInstaller({folder:'/x/game',write:async()=>{tries++;if(tries===1)throw Error('File exists.');return {already:true};},quit:()=>calls.push('back')});
  app.key('\r');assert.equal(tries,0);app.key('\r');await tick();assert.match(app.lines(100).join('\n'),/File exists\.[^]*> Try again[^]*Back to the menu/);
  app.key('\r');await tick();assert.match(app.lines(100).join('\n'),/Already installed/);assert.equal(tries,2);
  app.key('\r');assert.deepEqual(calls,['back']);
});
