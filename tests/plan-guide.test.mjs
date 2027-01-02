import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import stringWidth from 'string-width';
import {folderStages,nextStage,planPulls,readStages} from '../src/bmad-stage.mjs';
import {bmadInstallArgs,createGuide,messageFor,nextStep,readAnswers,saveAnswers,switchToBmadSetup} from '../src/plan-guide.mjs';
import {PLAN,TOOLS,menuLines,menuTools,press} from '../src/menu.mjs';

const SEVEN={'.claude/skills/bmad/SKILL.md':'','_bmad/config.toml':''},SIX={'.claude/skills/bmad-help/SKILL.md':'','.claude/skills/gds-gdd/SKILL.md':'','_bmad/config.toml':''};
const E='_bmad-output/epic-pay/',EPIC='---\ntype: epic\ntitle: Pay\nrefined: true\n---\n',TOML='[[entry]]\nid = 1\ntitle = "Card"\n',STORY='---\nid: 1\ntype: story\ntitle: Card\nrefined: true\n---\nPay by card.\n';
const READY={[E+'epic-pay.md']:EPIC,[E+'tickets/tickets.toml']:TOML,[E+'tickets/story-card.md']:STORY};
const stages=(files,options)=>readStages({paths:Object.keys(files),read:async list=>list.map(path=>({path,text:files[path]}))},options);
const status=found=>found.stages.map(item=>item.status).join(' ');
const next=async(files,more={})=>nextStep({local:await stages(files,more),remote:null,...more});

test('the stage comes from the files, for BMAD 7 and for games',async()=>{
  const empty=await stages({});
  assert.ok(empty.fresh);assert.equal(nextStage(empty.stages).key,'setup');
  assert.equal((await stages({'.claude/skills/bmad/SKILL.md':''})).stages[0].detail,'installed, not set up yet');
  assert.equal(status(await stages({...SEVEN,'_bmad-output/brief-shop/brief-shop.md':'---\nstatus: draft\n---\n'})),'passed draft pending pending pending pending');
  assert.equal(status(await stages({...SEVEN,'_bmad-output/prd-shop/prd-shop.md':''})),'passed skipped passed pending pending pending');
  assert.equal(status(await stages({...SEVEN,'_bmad-output/prd-shop/prd-shop.md':''},{skipped:['design']})),'passed skipped passed skipped pending pending');
  assert.equal(status(await stages({...SEVEN,[E+'epic-pay.md']:EPIC.replace('true','false')})),'passed skipped draft pending pending pending');
  assert.equal(status(await stages({...SEVEN,...READY,[E+'tickets/story-card.md']:STORY.replace('refined: true','refined: false')})),'passed skipped passed skipped passed pending');
  assert.equal(status(await stages({...SEVEN,...READY})),'passed skipped passed skipped passed passed');
  const game=await stages({...SIX,'docs/gdd/gdd.md':'','docs/gdd/epics.md':'## Epic 1: Start\n\n### Story 1.1: Move\n\nText\n'});
  assert.deepEqual([game.version,game.game,game.helper,status(game)],[6,true,'bmad-help','passed skipped passed skipped passed pending']);
});

test('common names of any project are no plan',async()=>{
  const found=await stages({'docs/architecture.md':'','docs/ux.md':'','docs/requirements.md':'','_bmad/bmm/prd.md':'','src/a.js':'','src/b.js':'','src/c.js':'','src/d.js':'','src/e.js':''});
  assert.ok(!found.planned);assert.ok(!found.fresh,'it has code');
  assert.ok((await stages({...SEVEN,'_bmad-output/odd.md':''})).unknown);
});

test('each stage has one next step, with the text for each place',async()=>{
  const answers={what:'app',have:'idea',size:'some'};
  assert.equal((await next({},{answers})).install,7);
  assert.equal((await next({},{answers:{...answers,what:'game'}})).install,6);
  assert.match((await next({},{answers:{...answers,size:'small'}})).title,/do not need a plan/);
  assert.equal((await next({'.claude/skills/bmad/SKILL.md':''},{answers})).ask.text,'setup');
  const {ask}=await next(SEVEN,{answers});
  assert.equal(messageFor(ask,'claude'),'/bmad It is an app or a service. I only have an idea. It is a few features, so keep the planning short. What should I do first?');
  assert.match(messageFor(ask,'codex'),/^\$bmad /);assert.match(messageFor(ask,'duet','~/shop'),/^In the project ~\/shop, use its skill "bmad"/);
  assert.match(messageFor((await next(SIX,{answers})).ask,'claude'),/^\/bmad-help /);
  assert.doesNotMatch((await next({...SEVEN,'_bmad-output/prd-shop/prd-shop.md':''},{answers})).ask.text,/only have an idea/,'the documents say it now');
  assert.doesNotMatch(messageFor((await next({'.claude/skills/gds-gdd/SKILL.md':'','gdd.md':''})).ask,'claude'),/^\//,'there is no skill to call');
});

test('BMAD installer arguments include Method and Creative',()=>{
  assert.deepEqual(bmadInstallArgs(7),['--yes','bmad-method','install','-m','method,creative','-t','claude-code,codex','-y']);
  assert.deepEqual(bmadInstallArgs(6),['--yes','bmad-method@6','install','--modules','bmm,gds','--tools','claude-code,codex']);
});

test('with stories, the guide goes on until GitHub has them',async()=>{
  const files={...SEVEN,...READY},there={...await stages(files),planning:{method:'bmad'}};
  assert.match((await next(files)).title,/Put the project on GitHub/);
  assert.match((await next(files,{repo:'o/r'})).title,/Look at GitHub again/);
  const none={stages:[],started:false};
  assert.match((await next(files,{repo:'o/r',remote:none})).title,/Bring the plan to GitHub/);
  assert.match((await next(files,{repo:'o/r',remote:none,pulls:[{number:7,title:'Plan',url:'u'}]})).title,/Merge pull request #7/);
  assert.deepEqual(JSON.parse((await next(files,{repo:'o/r',remote:{...there,planning:undefined}})).setting),{planning:{method:'bmad',epics:'_bmad-output/epic-pay'}});
  assert.ok((await next(files,{repo:'o/r',remote:there})).finished);
  assert.equal((await next(SEVEN,{repo:'o/r',remote:there})).command,'git pull','this folder is behind');
});

test('a folder is read without leaving it, and never changed',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root=join(dir,'game'),put=(path,text)=>{mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),text);};
  mkdirSync(root);execFileSync('git',['init','-q'],{cwd:root});
  assert.ok((await folderStages(root)).fresh);
  put('.gitignore','_bmad/\n.claude/\n');for(const [path,text] of Object.entries({...SEVEN,...READY}))put(path,text);
  put('.branch-valet/config.json','{"planning":{"method":"bmad"}}');
  const found=await folderStages(root);
  assert.ok(found.setUp,'also when Git ignores it');assert.ok(found.ready);assert.equal(found.planning.method,'bmad');
  writeFileSync(join(dir,'secret.md'),EPIC);rmSync(join(root,E,'epic-pay.md'));symlinkSync(join(dir,'secret.md'),join(root,E,'epic-pay.md'));
  assert.notEqual((await folderStages(root)).epics[0].title,'Pay');
  assert.deepEqual(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).match(/\S+$/gm),['.branch-valet/','.gitignore','_bmad-output/']);
});

test('only pull requests with files of the plan count',async()=>{
  const pull=(number,...paths)=>({number,title:'T\n'+number,url:'u'+number,files:paths.map(path=>({path}))});
  const run=async()=>({stdout:JSON.stringify([pull(1,'src/a.js','README.md'),pull(2,'docs/gdd/epics.md'),pull(3,'_bmad-output/x/x.md'),pull(4,'_bmad/bmm/prd.md')])});
  assert.deepEqual((await planPulls('o/r',{run})).map(item=>[item.number,item.title]),[[2,'T 2'],[3,'T 3']]);
});

test('the screen asks, remembers, copies and follows the documents',async()=>{
  let files={},copied=[],saved,left=0,opened=[];
  const guide=createGuide({folder:'/x/shop',read:async()=>({local:await stages(files),remote:null,pulls:[]}),save:answers=>{saved=answers;},copy:text=>copied.push(text)>0,open:url=>opened.push(url),menu:true,quit:()=>{left++;}});
  const text=(...size)=>guide.lines(...size).join('\n').replace(/\x1b\[[\d;]*m/g,'');
  assert.match(text(),/Reading the project/);await guide.look();
  assert.match(text(),/Question 1 of 3/);guide.key('1');guide.key('\x1b');assert.match(text(),/Question 1/);
  guide.key('1');guide.key('\x1b[B');guide.key('\r');guide.key('3');
  assert.deepEqual(saved,{skipped:[],what:'app',have:'notes',size:'whole'});
  assert.match(text(),/BMAD +not in this project · you are here/);guide.key('\r');assert.match(text(),/Choose where to install BMAD in \/x\/shop/);assert.match(text(),/Install on bmad-setup/);guide.key('\x1b');guide.key('c');assert.equal(copied.length,0);
  files={...SEVEN,'_bmad-output/prd-shop/prd-shop.md':''};await guide.look(false);
  assert.match(text(),/Design \(optional\) +you are here/);guide.key('\x1b[B');guide.key('\x1b[B');guide.key('\r');assert.match(copied.at(-1),/^In the project \/x\/shop/);
  guide.key('\x1b[B');guide.key('\r');assert.equal(opened.at(-1),'/x/shop/_bmad-output/prd-shop/prd-shop.md');
  guide.key('\x1b[B');guide.key('\r');assert.deepEqual(saved.skipped,['design']);await new Promise(resolve=>setImmediate(resolve));
  for(let i=0;i<2;i++)guide.key('\x1b[B');guide.key('\r');assert.match(opened.at(-1),/docs\/plan-guide\.md$/);
  for(const width of [40,60,80,120])for(let height=18;height<45;height++){const lines=guide.lines(width,height);assert.ok(lines.length<=height,width+'x'+height+': '+lines.length);for(const line of lines)assert.ok(stringWidth(line)<=width,line);}
  guide.key('\x1b');assert.equal(left,1);
});

test('BMAD installs from the guide menu after confirmation and refreshes the project',async()=>{
  let files={},version,target,installed=false;
  const guide=createGuide({folder:'/x/shop',branch:'feature/test',answers:{what:'app',have:'idea',size:'whole'},read:async()=>({local:await stages(installed?SEVEN:files),remote:null,pulls:[]}),install:async(value,where)=>{version=value;target=where;installed=true;return 0;}});
  await guide.look();
  assert.match(guide.lines().join('\n'),/> Install BMAD[^]*↑\/↓ move   Enter choose/);
  assert.doesNotMatch(guide.lines().join('\n'),/i install BMAD/);
  guide.key('\r');assert.match(guide.lines().join('\n'),/Continue on current branch \(feature\/test\)[^]*Install on bmad-setup \(for a PR\)/);
  guide.key('\r');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(version,7);assert.equal(target,'current');assert.equal(guide.state.found.local.version,7);
  assert.match(guide.lines().join('\n'),/BMAD +version 7/);
  assert.doesNotMatch(guide.lines().join('\n'),/i install BMAD/);
});

test('the install menu can target bmad-setup for a pull request',async()=>{
  let target;
  const guide=createGuide({folder:'/x/shop',branch:'feature/test',answers:{what:'app',have:'idea',size:'whole'},read:async()=>({local:await stages({}),remote:null,pulls:[]}),install:async(_,where)=>{target=where;return 1;}});
  await guide.look();guide.key('\r');guide.key('\x1b[B');
  await guide.look(false);
  assert.match(guide.lines().join('\n'),/Continue on current branch \(feature\/test\)[^]*> Install on bmad-setup/);
  guide.key('\r');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(target,'bmad-setup');
  assert.match(guide.lines().join('\n'),/BMAD installer exited with code 1/);
});

test('bmad-setup is created only from a clean worktree',async t=>{
  const root=mkdtempSync(join(tmpdir(),'bmad-branch-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  execFileSync('git',['init','-q'],{cwd:root});
  execFileSync('git',['-c','user.name=BranchValet test','-c','user.email=test@example.com','commit','--allow-empty','-m','initial'],{cwd:root});
  writeFileSync(join(root,'uncommitted.txt'),'work in progress');
  await assert.rejects(switchToBmadSetup(root),/Commit or stash the current changes/);
  rmSync(join(root,'uncommitted.txt'));
  await switchToBmadSetup(root);
  assert.equal(execFileSync('git',['branch','--show-current'],{cwd:root,encoding:'utf8'}).trim(),'bmad-setup');
});

test('a plan that is only on GitHub is not asked about, but brought here',async()=>{
  const remote=await stages({'_bmad-output/prd-shop/prd-shop.md':''}),guide=createGuide({folder:'/x/shop',repo:'o/r',read:async()=>({local:await stages({}),remote,pulls:[]})});
  await guide.look();
  assert.match(guide.lines(100,40).join('\n'),/Bring the plan to this folder[^]*already has a plan[^]*git pull/);
});

test('answers stay on this computer, one file for each folder',()=>{
  assert.deepEqual(readAnswers('/x/none'),{skipped:[]});
  saveAnswers('/x/one',{what:'game',size:'odd',skipped:['design','needs']});
  assert.deepEqual(readAnswers('/x/one'),{what:'game',skipped:['design']});assert.deepEqual(readAnswers('/x/two'),{skipped:[]});
});

test('the menu offers the guide only while there is something to plan',async()=>{
  const names=plan=>menuTools(plan).map(tool=>tool.key).join(''),code=Object.fromEntries([...'abcdef'].map(name=>['src/'+name+'.js','']));
  assert.equal(names(null),'idcrts');assert.equal(names(await stages({})),'bidcrts');assert.equal(names(await stages(code)),'idcrtsb');
  assert.equal(names({...await stages({}),planning:{method:'none'}}),'idcrts');
  assert.equal(names({...await stages(READY),planning:{method:'bmad'}}),'idcrts');
  assert.equal(menuTools(await stages(READY)).at(-1).about,'next: bring the plan to GitHub');
  assert.equal(menuTools(await stages({...SEVEN,'_bmad-output/brief-x/brief-x.md':''})).at(-1).about,'next: requirements');
  const tools=[PLAN,...TOOLS];
  assert.deepEqual(press('b',3,'',[],tools),{selected:0,open:true});assert.equal(press('i',0,'',[],tools).open,false);
  assert.match(menuLines({selected:0,tools}).join('\n'),/B\/I\/D\/C\/R\/T\/S open directly/);
  for(const width of [40,80,120])for(let height=9;height<40;height++)assert.ok(menuLines({selected:0,tools,width,height}).length<=height);
});
