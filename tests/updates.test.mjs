import {execFileSync,spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import {updateLines} from '../src/menu.mjs';
import {headerLines} from '../src/running-work.mjs';
import {VERSION,inUse,installed,latest,newer,summaryOf,update,updateCommand,updateNow,watchUpdates} from '../src/updates.mjs';

const temp=(t,name)=>{const dir=realpathSync(mkdtempSync(join(tmpdir(),name)));t.after(()=>{execFileSync('chmod',['-R','u+w',dir]);rmSync(dir,{recursive:true,force:true});});return dir;};
const json=(data,ok=true)=>({ok,status:ok?200:404,json:async()=>data});

test('the newest version comes from npm and its summary from the release',async()=>{
  const asked=[];
  const found=await latest({now:()=>7,ask:async(url,options)=>{asked.push([url,options.headers['user-agent']]);return /npmjs/.test(url)?json({version:'9.4.0'}):json({body:'## v9.4.0\n\nFaster **reviews**, see [this](https://x.y).\n\n- more'});}});
  assert.deepEqual(found,{version:'9.4.0',summary:'Faster reviews, see this.',url:'https://github.com/codealchemist/branch-valet/releases/tag/v9.4.0',checked:7});
  assert.deepEqual(asked,[['https://registry.npmjs.org/branch-valet/latest','branch-valet'],['https://api.github.com/repos/codealchemist/branch-valet/releases/tags/v9.4.0','branch-valet']]);
  assert.equal((await latest({ask:async url=>/npmjs/.test(url)?json({version:'9.4.0'}):json({},false)})).summary,'');
  await assert.rejects(latest({ask:async()=>json({version:'9.4.0; rm -rf'})}),/did not give a version/);
  assert.equal(summaryOf('\x1b[31m- `a` _b_'),'a b');assert.equal(summaryOf('x'.repeat(300)).length,100);
});

test('it looks at the start and every 8 hours, never from a checkout, and a failure is silent',async()=>{
  let now=0,looks=0;const kept=[],options={ours:true,hours:8,every:5,now:()=>now,keep:found=>kept.push(found),find:async()=>{looks++;if(looks===1)throw Error('offline');return looks;}};
  const stop=watchUpdates(options);
  await wait(40);assert.deepEqual([looks,kept],[1,[]]);
  now=8*3600000;await wait(40);assert.deepEqual([looks,kept],[2,[2]]);
  stop();now*=3;await wait(20);assert.equal(looks,2);
  watchUpdates({...options,hours:0})();watchUpdates({...options,ours:false})();assert.equal(looks,2);
  assert.equal(installed('/usr/local/lib/node_modules/branch-valet'),true);assert.equal(installed('/x/dev/branch-valet'),false);
});

test('a newer version shows in the header and in the menu',t=>{
  const root=temp(t,'update-'),before=process.env.DISPATCH_STATE_DIR;process.env.DISPATCH_STATE_DIR=root;
  t.after(()=>{if(before===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=before;});
  assert.equal(newer({ours:true}),null);
  writeFileSync(join(root,'update.json'),JSON.stringify({version:'0.4.0',summary:'Faster.',url:'u'}));
  assert.equal(newer({ours:true,current:'0.3.2'}).version,'0.4.0');assert.equal(newer({ours:true,current:'0.4.0'}),null);assert.equal(newer({ours:false,current:'0.3.2'}),null);
  const [title]=headerLines({update:'⬆️ update available',title:'Issues console  o/r',jobs:[],updated:'now',seconds:60},60);
  assert.match(title,/^Issues console  o\/r +⬆️ update available$/);
  assert.equal(headerLines({title:'Issues console',jobs:[],updated:'now',seconds:60},60)[0],'Issues console');
  assert.match(updateLines({version:'0.4.0',summary:'Faster.',url:'https://x',current:'0.3.2'},0).join('\n'),/New version available: 0\.4\.0 \(you have 0\.3\.2\)\n {2}Faster\.\n {2}Changelog: https:\/\/x\n\n> Update now\n {2}Later/);
});

test('an update waits for the consoles and the agents of this copy',async()=>{
  const folder='/lib/node_modules/branch-valet',list=['  1 node '+folder+'/src/dispatcher.mjs /x','  2 node '+folder+'/src/cli.mjs','  3 /bin/sh '+folder+'/tools/agent-sandbox/bin/agent-runtime.sh work','  4 node /x/dev/branch-valet/src/duet.mjs','  5 vim '+folder+'/README.md'].join('\n');
  assert.deepEqual(await inUse({folder,run:async()=>({stdout:list})}),['an Issues console','work of an agent']);
  const said=[],use=[['the dashboard'],['the dashboard'],[]];let ran=0;
  const done=await update('0.4.0',{say:text=>said.push(text),use:async()=>use.shift(),pause:async()=>{},command:async()=>({shown:'npm install -g branch-valet@0.4.0'}),go:async()=>{ran++;return 0;}});
  assert.deepEqual([done,ran,said.length],[true,1,3]);assert.match(said[0],/Waiting for the dashboard/);assert.equal(said[1],'$ npm install -g branch-valet@0.4.0');
  assert.equal(await update('0.4.0',{say(){},use:async()=>[],command:async()=>({shown:''}),go:async()=>1}),false);
  await assert.rejects(updateNow({ours:false}),/checkout/);
  const none=[];await updateNow({ours:true,find:async()=>({version:VERSION}),say:text=>none.push(text)});assert.match(none[0],/is the newest version/);
});

test('it only updates with the npm that installed it',async t=>{
  const root=temp(t,'npm-'),folder=join(root,'lib/node_modules/branch-valet');mkdirSync(folder,{recursive:true});
  const run=answer=>async()=>({stdout:answer+'\n'});
  assert.deepEqual((await updateCommand('0.4.0',{folder,run:run(join(root,'lib/node_modules'))})).args,['install','-g','branch-valet@0.4.0']);
  await assert.rejects(updateCommand('0.4.0',{folder,run:run(root)}),/not installed by the npm of this terminal/);
  await assert.rejects(updateCommand('latest; x',{folder}),/not a version/);
});

test('the package works from a folder that nobody can change, in another repository',{timeout:60000},t=>{
  const dir=temp(t,'package-'),source=fileURLToPath(new URL('..',import.meta.url)),npm=args=>execFileSync('npm',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','ignore'],env:{...process.env,npm_config_cache:join(dir,'cache')}});
  const [{filename,files}]=JSON.parse(npm(['pack','--json','--pack-destination',dir])),names=files.map(file=>file.path);
  assert.ok(!names.some(name=>/^(?:tests|docs|\.github|node_modules)\/|\/tests\//.test(name)),'only what the program needs');
  for(const name of ['src/cli.mjs','web/index.html','assets/branch-valet.txt','LICENSE','THIRD_PARTY_NOTICES.md','tools/agent-sandbox/Dockerfile','tools/agent-sandbox/agent.Dockerfile','tools/agent-sandbox/agents/adapters/claude/package-lock.json','tools/agent-sandbox/agents/adapters/codex/usage.py','tools/agent-sandbox/agents/adapters/grok/etc/requirements.toml','tools/agent-sandbox/python/wheels.txt','tools/agent-sandbox/browser/package-lock.json','tools/agent-sandbox/proxy/squid.conf'])assert.ok(names.includes(name),name);
  // Like npm install -g, without the network.
  const lib=join(dir,'lib/node_modules'),home=join(lib,'branch-valet'),bin=join(dir,'bin');
  mkdirSync(home,{recursive:true});mkdirSync(bin);execFileSync('tar',['-xzf',join(dir,filename),'-C',home,'--strip-components=1']);
  symlinkSync(join(source,'node_modules'),join(home,'node_modules'));symlinkSync(join(home,'src/cli.mjs'),join(bin,'branch-valet'));
  chmodSync(join(home,'src/cli.mjs'),0o755);
  assert.ok(statSync(join(home,'tools/agent-sandbox/bin/agent-runtime.sh')).mode&0o100,'the scripts can run');
  execFileSync('chmod',['-R','a-w',home]);
  const repo=join(dir,'game');mkdirSync(join(repo,'src'),{recursive:true});execFileSync('git',['init','-q'],{cwd:repo});
  writeFileSync(join(dir,'gh'),'#!/bin/sh\necho \'{"nameWithOwner":"o/game","defaultBranchRef":{"name":"main"},"viewerPermission":"WRITE"}\'\n',{mode:0o755});
  const run=args=>spawnSync(join(bin,'branch-valet'),args,{cwd:join(repo,'src'),encoding:'utf8',env:{...process.env,HOME:join(dir,'home'),DISPATCH_STATE_DIR:join(dir,'state'),PATH:[join(process.execPath,'..'),dir,process.env.PATH].join(':')}});
  assert.equal(run(['--version']).stdout.trim(),VERSION);
  const help=run(['--help']);assert.equal(help.status,0);assert.match(help.stdout,/^Usage: branch-valet/);
  const routing=run(['usage','--text']);assert.equal(routing.status,0,routing.stderr);
  assert.deepEqual(readdirSync(repo).sort(),['.git','src'],'nothing is written into the repository');
  assert.ok(!existsSync(join(home,'.dispatcher-state.json')));
  assert.equal(JSON.parse(readFileSync(join(home,'package.json'),'utf8')).private,undefined);
});
