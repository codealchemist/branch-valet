import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import {applyLabels,labelDefinitions,labelPlan} from '../src/labels.mjs';
import {background,consequence,createSetup,outputLines} from '../src/setup.mjs';
import {PROGRAMS,checks,completePath,stepsFor} from '../src/setup-checks.mjs';

const settle=async test=>{for(let i=0;i<200&&!test();i++)await wait(5);assert.ok(test(),'did not settle');};
// A computer whose programs appear when their command runs.
function machine(change={}){
  const have={node:true,git:true,gh:true,docker:true,python:true,images:true,security:true,claude:true,codex:true,labels:false,...change.have};
  const log=[],state={read:{root:'/x/game',repo:'o/game',permission:'WRITE'}};let ended;
  const effects={
    check:()=>async id=>/:models$/.test(id)?{state:'ok',detail:'fine'}:change.found?.(id,have)||(have[id]?{state:'ok',detail:'fine'}:{state:'missing',detail:id==='labels'?'2 to create':'not installed'}),
    run(id,command,output){log.push(command.shown);output('Downloading '+id+'\n');return {done:Promise.resolve(change.run?.(id,have,output)||(have[id]=true,{code:0})),cancel(){}};},
    async terminal(command){log.push('terminal '+command.shown);const id=/docker|git$/.test(command.shown)?command.shown.includes('docker')?'docker':'git':/gh auth/.test(command.shown)?'gh':/claude/.test(command.shown)?'claude':'codex';have[id]=true;return 0;},
    async openDocker(){log.push('open docker');have.docker=true;return true;},
    open:url=>log.push('page '+url),async labels(project){log.push('labels '+project.repo);have.labels=true;},accept:repo=>log.push('accept '+repo),
    save:(agents,scope)=>log.push('save '+agents+(scope?' '+scope:'')),read:async()=>state.read
  };
  const app=createSetup({project:change.project||state.read,agents:change.agents||['claude','codex'],choose:change.choose,always:change.always,menu:change.menu,brew:()=>change.brew===false?'':'/opt/homebrew/bin/brew',deps:effects,finish:(value,now)=>{ended=value||(now?'now':'quit');}});
  return {app,log,have,ended:()=>ended,text:(width=100,height=50)=>app.lines(width,height).join('\n'),stage:name=>settle(()=>app.s.stage===name)};
}

test('in a second repository it only asks once, about the labels',async()=>{
  const m=machine();
  await m.app.begin();
  assert.equal(m.app.s.stage,'overview');
  assert.match(m.text(),/First time in o\/game/);assert.match(m.text(),/Labels on GitHub\s+2 to create/);assert.doesNotMatch(m.text(),/Docker Desktop/);
  assert.deepEqual(m.log,[],'nothing changes before the answer');
  m.app.key('\r');await settle(m.ended);
  assert.deepEqual(m.log,['labels o/game','accept o/game']);assert.equal(m.ended().project.repo,'o/game');
});

test('opened from the start menu, it goes back there',async()=>{
  const m=machine({menu:true,always:true,have:{labels:true}});await m.app.begin();
  assert.match(m.text(),/Change the agents[^]*Back to the menu[^]*q back to the menu/);assert.doesNotMatch(m.text(),/Quit|q quit/);
  m.app.key('\r');await m.stage('done');assert.match(m.text(),/Back to the menu/);assert.doesNotMatch(m.text(),/Close/);
  m.app.key('\r');assert.equal(m.ended().project.repo,'o/game');
  const n=machine({menu:true,always:true});await n.app.begin();n.app.key('q');assert.equal(n.ended(),'quit');
  const c=machine({menu:true,always:true});await c.app.begin();c.app.key('\x03');assert.equal(c.ended(),'now','Ctrl+C leaves BranchValet');
});

test('leaving changes nothing',async()=>{
  const m=machine();await m.app.begin();m.app.key('q');
  assert.equal(m.ended(),'quit');assert.deepEqual(m.log,[]);
});

test('a missing program is installed after a yes to its exact command, and the rest goes on',async()=>{
  const m=machine({have:{docker:false,images:false,security:false,claude:false,codex:false}});
  await m.app.begin();
  assert.match(m.text(),/✗ Docker Desktop\s+not installed · runs the agents/);assert.match(m.text(),/○ Docker images\s+needs Docker Desktop/);
  m.app.key('\r');await m.stage('step');
  assert.match(m.text(),/  brew install --cask docker-desktop\n  Free for personal use[\s\S]*> {3}Install with Homebrew\n {4}Close and install it by hand: docs\.docker\.com/);
  assert.deepEqual(m.log,[]);
  m.app.key('\r');await settle(()=>m.app.s.stage==='step'&&m.app.s.step==='images');
  assert.match(m.text(),/Build the images/);
  m.app.key('\r');await settle(()=>m.app.s.step==='security'&&m.app.s.stage==='step');
  m.app.key('\r');await settle(()=>m.app.s.step==='claude'&&m.app.s.stage==='step');
  m.app.key('\r');await settle(()=>m.app.s.step==='codex'&&m.app.s.stage==='step');
  m.app.key('\x1b[B');m.app.key('\r');await settle(m.ended);
  assert.deepEqual(m.log,['brew install --cask docker-desktop','agent-runtime.sh build claude','agent-runtime.sh build codex','branch-valet security-setup','terminal sign-in.sh claude','labels o/game','accept o/game']);
});

test('without Homebrew it only offers the official page, and Docker can wait',async()=>{
  const m=machine({brew:false,have:{docker:false}});
  await m.app.begin();m.app.key('\r');await m.stage('step');
  assert.doesNotMatch(m.text(),/Install with Homebrew/);assert.match(m.text(),/Without Docker, the\s+agents cannot work and nothing can be pushed/);
  m.app.key('\x1b[B');m.app.key('\r');await settle(m.ended);
  assert.deepEqual(m.log,['labels o/game','accept o/game']);
  const hand=machine({brew:false,have:{git:false}});
  await hand.app.begin();hand.app.key('\r');await hand.stage('step');hand.app.key('\r');
  assert.deepEqual([hand.log,hand.ended()],[['page '+PROGRAMS.git.page],'quit']);
});

test('a failed install shows its last lines, and a password is typed in the terminal',async()=>{
  const m=machine({have:{docker:false},run:(id,have,output)=>{output('==> Moving\nsudo: a terminal is required to read the password\n');return {code:1};}});
  await m.app.begin();m.app.key('\r');await m.stage('step');m.app.key('\r');await settle(()=>m.app.s.error);
  assert.match(m.text(),/needs the password of this Mac\.[\s\S]*│ sudo: a terminal is required[\s\S]*brew install --cask docker-desktop[\s\S]*Continue in the terminal/);
  m.app.key('l');assert.match(m.text(),/==> Moving/);m.app.key('\x1b');
  m.app.key('\r');await settle(m.ended);
  assert.deepEqual(m.log.slice(0,2),['brew install --cask docker-desktop','terminal brew install --cask docker-desktop']);
});

test('a Docker Desktop that is closed is opened, not installed',async()=>{
  const m=machine({have:{docker:false},found:(id,have)=>id==='docker'&&!have.docker&&{state:'missing',detail:'installed, not running',stopped:true,app:true}});
  await m.app.begin();m.app.key('\r');await m.stage('step');assert.match(m.text(),/open -a Docker/);
  m.app.key('\r');await settle(m.ended);assert.equal(m.log[0],'open docker');
});

test('when gh was missing, the exact repository is asked about before its labels change',async()=>{
  const m=machine({project:{root:'/x/game',problem:{kind:'gh',text:'no gh'}},have:{gh:false}});
  await m.app.begin();m.app.key('\r');await m.stage('step');m.app.key('\r');await settle(()=>m.app.s.step==='labels'&&m.app.s.stage==='step');
  assert.deepEqual(m.log,['brew install gh']);assert.match(m.text(),/Changes o\/game on GitHub: 2 to create/);
  m.app.key('\r');await settle(m.ended);assert.deepEqual(m.log.slice(1),['labels o/game','accept o/game']);
});

test('the agents are chosen first, for all repositories or for one',async()=>{
  const m=machine({choose:true});
  assert.match(m.text(),/Which agents[\s\S]*\[x\] Claude[\s\S]*\[x\] Codex[\s\S]*\[ \] Copilot[\s\S]*each agent reviews the work of the other/);
  m.app.key('\x1b[B');m.app.key(' ');assert.match(m.text(),/Claude works on issues\. Its work is reviewed by you/);
  m.app.key('r');assert.match(m.text(),/Only for o\/game/);m.app.key('\r');await m.stage('overview');
  assert.deepEqual(m.log,['save claude o/game']);
  const none=machine({choose:true,agents:[]});none.app.key('\r');assert.equal(none.app.s.stage,'agents');
  assert.match(consequence(['copilot']),/Nobody works on issues/);assert.match(consequence(['codex','copilot']),/Copilot or you\. You choose the level/);
  assert.deepEqual(stepsFor(['copilot'],'').map(step=>step.id),['node','git','gh','docker','python','images','security']);
});

test('setup stays open at the end, and a repository without write access stops',async()=>{
  const m=machine({always:true,have:{labels:true}});await m.app.begin();m.app.key('\r');await m.stage('done');assert.match(m.text(),/Everything that you chose is ready/);
  const blocked=machine({found:id=>id==='labels'&&{state:'blocked',detail:'your GitHub account cannot write in this repository'}});
  await blocked.app.begin();assert.match(blocked.text(),/cannot write/);blocked.app.key('\x1b[B');blocked.app.key('\r');
  assert.deepEqual([blocked.log,blocked.ended()],[[],'quit']);
});

test('it fits in a low and narrow window and keeps the question',async()=>{
  const m=machine({have:{docker:false}});await m.app.begin();m.app.key('\r');await m.stage('step');
  const lines=m.app.lines(60,20);assert.ok(lines.length<=20,String(lines.length));assert.match(lines.join('\n'),/Install with Homebrew[\s\S]*q quit/);
});

test('the checks only read, and never touch the shims that open a window',async()=>{
  const calls=[];
  const run=async(file,args)=>{calls.push(file+' '+args.join(' '));
    if(file==='xcode-select')throw Error('no tools');if(file==='docker')throw Object.assign(Error('x'),{stderr:'Cannot connect to the Docker daemon'});
    if(args[1]==='--help')return '--slurp';if(args[0]==='api')throw Object.assign(Error('x'),{stderr:'gh auth login'});return '';};
  const check=checks({run,platform:'darwin',exists:()=>true,find:name=>'/'+(['git','python3'].includes(name)?'usr/bin/':'opt/homebrew/bin/')+name});
  assert.equal((await check('git')).detail,'not installed');assert.equal((await check('python')).detail,'not installed');
  assert.ok(!calls.some(call=>/^(git|python3)/.test(call)));
  assert.deepEqual(await check('gh'),{state:'missing',detail:'not signed in',signIn:true});
  assert.deepEqual(await check('docker'),{state:'missing',detail:'installed, not running',stopped:true,app:true});
  const old=checks({run:async(file,args)=>args[0]==='version'?'28.0.0|Docker Desktop 4.50.0 (1)':'',find:()=>'/x',exists:()=>false,platform:'linux'});
  assert.match((await old('docker')).detail,/4\.50\.0 is too old/);
  assert.equal((await checks({project:{repo:'o/r',permission:'READ'}})('labels')).state,'blocked');
});

test('programs that were just installed are found',()=>{
  const env={PATH:'/usr/bin'};completePath(env,file=>file==='/opt/homebrew/bin/brew','darwin');
  assert.equal(env.PATH,'/usr/bin:/opt/homebrew/bin');
});

test('a background command cannot read this terminal, is saved and can be canceled',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'setup-'));t.after(()=>rmSync(folder,{recursive:true,force:true}));
  let text='';
  const run=script=>background('docker',{file:'/bin/sh',args:['-c',script],shown:'brew x'},part=>{text+=part;},{folder});
  assert.deepEqual(await run('echo one; (echo no </dev/tty) 2>/dev/null || echo alone; exit 3').done,{code:3,canceled:false});
  assert.equal(text,'one\nalone\n');assert.match(readFileSync(join(folder,'docker.log'),'utf8'),/\$ brew x .*\none\nalone\n/);
  const slow=run('sleep 30');slow.cancel();assert.equal((await slow.done).canceled,true);
  assert.deepEqual(outputLines('10%\r50%\r100%\r\n\x1b[32mok\x1b[0m\n\n'),['100%','ok']);
});

test('labels: the standard ones, changed colors and own ones',async()=>{
  const calls=[],own=[{name:'Status:Ready',color:'000000'},{name:'area:ui',description:'Screens.'}];
  const existing=[...labelDefinitions.filter(label=>label.name!=='priority:low').map(label=>({...label})),{name:'mine',color:'FFFFFF',description:''}];
  const run=async args=>{calls.push(args.slice(0,3).join(' '));return JSON.stringify(existing);};
  const plan=await labelPlan('o/r',run,own);
  assert.deepEqual([plan.create.map(label=>label.name),plan.edit.map(label=>label.name+label.color)],[['priority:low','area:ui'],['status:ready000000']]);
  assert.ok((await applyLabels('o/r',run,own)).includes('area:ui'));
  assert.deepEqual(calls.slice(2),['label create priority:low','label create area:ui','label edit status:ready']);
});
