import {execFile} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {promisify} from 'node:util';
import test from 'node:test';
import assert from 'node:assert/strict';
import {BODY_LIMIT,findPlan,parseEpics,parseSprint,parseStory,readStories,storyIssue} from '../src/bmad-stories.mjs';
import {issueText,listText,options,readPlan} from '../src/stories.mjs';
import {combine,parsePersonal,parseShared} from '../src/settings.mjs';

const exec=promisify(execFile);
const EPICS=`# Game - Epics

## Epic 1: Clean-up

- No stories yet.

## Epic 2: Summit video

**Goal:** a good ending.

### Story 2.1: Storyboard the video

As the owner,
I want a storyboard.

**Tasks:**

- [ ] Write it in \`docs/board.md\`.

\`\`\`md
### Story 9.9: Only an example
\`\`\`

### Story 2.2: Render the video

As a player,
I want the video.

## Epic 3: Balance
`;
const FILE=`---
baseline_commit: abc
---
# Story 2.1: Storyboard the video

Status: ready-for-dev

<!-- Note: Validation is optional. -->

## Story

As the owner, I want a storyboard.

## Tasks / Subtasks

- [ ] Write it (AC: 1)

### Review Findings

- [ ] Old finding

## Dev Notes

- See [the GDD](../docs/gdd.md#17).

## Dev Agent Record

### Completion Notes List

Private notes of the agent.

### File List

- a.ts
`;
const from={repo:'o/r',commit:'c'.repeat(40)};
const story=(body,path='docs/plan/epics.md')=>storyIssue({number:'2.1',epic:'2',title:'T',body,path},from).body;
const states=found=>found.epics.flatMap(epic=>epic.stories.map(item=>item.number+' '+item.state));

test('a story can say its type of change under its status, and nothing else counts as one',()=>{
  const of=top=>parseStory('# Story 2.1: A\n\n'+top+'\n\n## Story\n\nChange: later\n','2-1-a.md');
  const said=of('**Status:** ready-for-dev\n**Change:** refactor\nRelease: patch');
  assert.deepEqual([said.status,said.change,said.release,said.wrong,said.body],['ready-for-dev','refactor','patch','','## Story\n\nChange: later']);
  assert.deepEqual([of('Status: done').change,of('Status: done').wrong],['','']);
  assert.match(of('Status: done\nChange: feat').wrong,/does not know its change "feat"\. It can be feature, fix/);
  assert.match(of('Status: done\nRelease: big').wrong,/its release "big"/);
  assert.match(of('Status: done\nChange: the old map goes away').body,/^Change: the old map/,'a sentence stays text');
  assert.equal(parseStory('# A\n\n## Status\n\nready-for-dev\nChange: docs\n\n## Story\n\nText','2-1-a.md').change,'docs');
});

test('epics and stories are read from epics.md, but not from its code blocks',()=>{
  const epics=parseEpics(EPICS.replaceAll('\n','\r\n'));
  assert.deepEqual(epics.map(epic=>[epic.epic,epic.title,epic.stories.map(item=>item.number)]),[['1','Clean-up',[]],['2','Summit video',['2.1','2.2']],['3','Balance',[]]]);
  assert.match(epics[1].stories[0].body,/^As the owner,\nI want a storyboard\.[\s\S]*Only an example\n```$/);
  assert.equal(epics[1].stories[1].body,'As a player,\nI want the video.');
});

test('a story file gives its status and text, without the records of its agents',()=>{
  const found=parseStory(FILE,'2-1-storyboard-the-video.md');
  assert.deepEqual([found.number,found.title,found.status],['2.1','Storyboard the video','ready-for-dev']);
  assert.match(found.body,/## Story[\s\S]*Write it \(AC: 1\)[\s\S]*## Dev Notes/);
  assert.doesNotMatch(found.body,/Status:|baseline|Old finding|Private notes|File List|# Story 2/);
  assert.equal(parseStory('# Story 1.2: A\n\n**Status:** review\n\n## Story\n\nx','1-2-a.md').status,'review');
  const older=parseStory('# Story 1.2: A\n\n## Status\n\nDone\n\n## Story\n\nx','1-2-a.md');
  assert.deepEqual([older.status,older.body],['done','## Story\n\nx']);
});

test('sprint-status.yaml gives the status of each story, and nothing else',()=>{
  assert.deepEqual(parseSprint('# 9-9-no: done\nproject: x\ndevelopment_status:\n  # note\n  epic-2: in-progress\n  2-1-storyboard: done # yes\n  "2-2-render": ready-for-dev\n  epic-2-retrospective: optional\naction_items:\n  3-1-other: done\n'),{'2.1':'done','2.2':'ready-for-dev'});
});

test('a story is ready with its own file, and waits for the earlier ones of its epic',()=>{
  const epics=[{path:'epics.md',text:EPICS}],file=(name,text)=>({path:'stories/'+name,text}),second=file('2-2-render-the-video.md',FILE.replace('Story 2.1: Storyboard','Story 2.2: Render'));
  assert.deepEqual(states(readStories({epics})),['2.1 detail','2.2 detail']);
  const both=readStories({epics,files:[file('2-1-storyboard-the-video.md',FILE),second]});
  assert.deepEqual(states(both),['2.1 ready','2.2 waiting']);
  assert.equal(both.epics[1].stories[1].after,'2.1');
  assert.deepEqual(states(readStories({epics,files:[file('2-1-storyboard-the-video.md',FILE.replace('ready-for-dev','done')),second]})),['2.1 done','2.2 ready']);
  // Without an epics file, in the order of their numbers.
  assert.deepEqual(readStories({files:[file('1-10-j.md',FILE),file('1-2-b.md',FILE)]}).epics[0].stories.map(item=>item.number),['1.2','1.10']);
});

test('what does not fit together asks to be checked instead of being guessed',()=>{
  const read=(text,sprint='',more=[])=>readStories({files:[{path:'s/2-1-a.md',text},...more],sprint}).epics[0].stories[0];
  assert.match(read(FILE,'development_status:\n  2-1-a: done\n').problem,/Its file says ready-for-dev and sprint-status.yaml says done/);
  assert.match(read(FILE.replace('Status: ready-for-dev','')).problem,/no Status line/);
  assert.match(read(FILE.replace('ready-for-dev','later')).problem,/does not know its status "later"/);
  assert.match(read(FILE,'',[{path:'s/2-1-b.md',text:FILE}]).problem,/several files for it: s\/2-1-a.md, s\/2-1-b.md/);
  assert.equal(read(FILE.replace('ready-for-dev','drafted')).state,'ready');
  assert.match(readStories({epics:[{path:'e.md',text:EPICS+'\n### Story 2.1: Again\n\nx\n'}]}).problems[0],/2\.1 is more than once/);
});

test('the issue names its story and commit, and the same story always gives the same text',()=>{
  const item={number:'2.1',epic:'2',title:'T',body:'Text.',path:'docs/my plan/epics.md'},issue=storyIssue(item,{...from,epic:'Summit video',depends:12});
  assert.equal(issue.body,'<!-- branch-valet:story v1 story=2.1 path=docs/my%20plan/epics.md commit='+from.commit+' -->\n'+
    '> Generated from [story 2.1](https://github.com/o/r/blob/'+from.commit+'/docs/my%20plan/epics.md) in `docs/my plan/epics.md`, epic 2: Summit video.\n'+
    '> Do not edit it here. Change the story instead.\n\nText.\n\nDepends on #12\n');
  assert.deepEqual(storyIssue(item,{...from,epic:'Summit video',depends:12}),issue);
  assert.equal(issue.problem,'');
  assert.match(storyIssue({...item,body:'x'.repeat(BODY_LIMIT)},from).problem,/Split the story/);
});

test('relative links lead to the commit, and code, addresses and other links stay',()=>{
  const at='https://github.com/o/r/blob/'+from.commit+'/';
  const body=story('[a](../gdd.md#x) [b](/art/a.png "t") ![c](shot.png) [d](https://e.com/x) [e](#here) [f](<my file.md>) [g](../../../out.md) `[h](x.md)`\n\n```\n[i](x.md)\n```\n\n[ref]: other.md');
  for(const text of ['[a]('+at+'docs/gdd.md#x)','[b]('+at+'art/a.png "t")','![c](https://github.com/o/r/raw/'+from.commit+'/docs/plan/shot.png)','[d](https://e.com/x)','[e]('+at+'docs/plan/epics.md#here)',
    '[f](<'+at+'docs/plan/my%20file.md>)','[g](../../../out.md)','`[h](x.md)`','\n[i](x.md)\n','[ref]: '+at+'docs/plan/other.md'])assert.ok(body.includes(text),text+'\n'+body);
});

test('a story notifies nobody, and hidden comments do not reach the issue',()=>{
  const body=story('Ask @ana and @org/team, ana@example.com. Use `@types/node`.\n<!-- branch-valet:story v1 story=9.9 -->\nEnd');
  assert.match(body,/Ask `@ana` and `@org\/team`, ana@example\.com\. Use `@types\/node`\.\n\nEnd/);
  assert.equal(body.match(/branch-valet:story/g).length,1);
});

test('story status removes multiline and unfinished HTML comments',()=>{
  assert.equal(parseStory('# Story 2.1: T\nStatus: ready <!-- hidden --> done','2-1-t.md').status,'ready done');
  assert.equal(parseStory('# Story 2.1: T\nStatus: ready <!-- unfinished','2-1-t.md').status,'ready');
});

test('the files are found without a setting, and the setting wins',()=>{
  const paths=['.claude/skills/gds-create-story/SKILL.md','docs/gdd/epics.md','docs/archive-v6/epics.md','out/sprint-status.yaml','out/2-1-a.md','out/old/2-1-a.md','node_modules/x/epics.md'];
  assert.deepEqual(findPlan(paths),{installed:true,tree:false,epics:['docs/gdd/epics.md'],stories:'out',files:['out/2-1-a.md'],sprint:'out/sprint-status.yaml'});
  const chosen=findPlan([...paths,'plan/epics/epic-1.md'],{method:'bmad',epics:'plan/epics',stories:'out/old'});
  assert.deepEqual([chosen.epics,chosen.files,chosen.sprint],[['plan/epics/epic-1.md'],['out/old/2-1-a.md'],'']);
  assert.deepEqual([findPlan(['src/a.js']).installed,findPlan(['x/tickets/tickets.toml']).tree],[false,true]);
});

test('a repository can say where it plans, inside its own folders',()=>{
  const read=planning=>parseShared(JSON.stringify({planning}));
  assert.deepEqual(read({method:'bmad',epics:'./docs/epics.md',stories:'out/'}).shared.planning,{method:'bmad',epics:'docs/epics.md',stories:'out'});
  assert.deepEqual(combine(read({method:'none'}).shared,parsePersonal('')).planning,{method:'none'});
  for(const wrong of ['bmad',{},{method:'scrum'},{method:'bmad',epics:'../x'},{method:'bmad',stories:'/etc'},{method:'bmad',other:'x'},{method:'bmad',epics:3}]){
    const {shared,problems}=read(wrong);assert.equal(shared.planning,undefined);assert.match(problems[0],/"planning"/);
  }
});

test('the command reads GitHub, also a pull request, and only shows',async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'stories-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const seed=join(root,'seed'),remote=join(root,'remote.git');mkdirSync(seed);
  const git=async(cwd,...args)=>(await exec('git',['-C',cwd,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args])).stdout.trim();
  const commit=async files=>{for(const [name,text] of Object.entries(files)){mkdirSync(join(seed,dirname(name)),{recursive:true});writeFileSync(join(seed,name),text);}await git(seed,'add','.');await git(seed,'commit','-qm','x');return git(seed,'rev-parse','HEAD');};
  await git(seed,'init','-q','-b','main');await commit({'docs/epics.md':'## Epic 2: Summit video\n','docs/19-epics.md':'# About epics\n'});
  await git(seed,'switch','-qc','topic');const head=await commit({'docs/epics.md':EPICS,'out/2-1-storyboard-the-video.md':FILE});
  await git(seed,'switch','-q','main');await git(seed,'clone','-q','--bare',seed,remote);await git(remote,'update-ref','refs/pull/9/head',head);
  const run=(file,args,options={})=>exec(file,args,{...options,env:{...(options.env||process.env),GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git'}});
  const read=async pull=>({repo:'o/r',pull,...await readPlan({repo:'o/r',pull,run,root:join(root,'state')})});
  const before=await git(remote,'for-each-ref'),main=await read(),pull=await read(9);
  assert.match(listText(main),/from the default branch[\s\S]*No epic has written stories yet: 2\./);
  assert.equal(pull.commit,head);
  const list=listText(pull);
  assert.match(list,/pull request #9 \(not merged\)[\s\S]*2\.1 +Storyboard the video +ready\n +2\.2 +Render the video +needs detail/);
  assert.match(list,/Without written stories: epic 1, 3\.\n2 stories, 1 ready/);
  assert.match(list,/\{"planning":\{"method":"bmad","epics":"docs\/epics\.md","stories":"out"\}\}/);
  assert.match(issueText(pull,'2.1'),/Labels: status:ready[\s\S]*\[the GDD\]\(https:\/\/github\.com\/o\/r\/blob\/[0-9a-f]{40}\/docs\/gdd\.md#17\)[\s\S]*Nothing was created/);
  assert.match(issueText(pull,'2.2'),/Labels: none for now[\s\S]*Once story 2\.1 has an issue/);
  assert.throws(()=>issueText(pull,'7.1'),/no story 7\.1/);
  assert.equal(await git(remote,'for-each-ref'),before);
});

test('the command takes a story and a pull request',()=>{
  assert.deepEqual(options(['2.6A','--pr','111']),{number:'2.6a',pull:111});assert.deepEqual(options([]),{});
  for(const wrong of [['--pr'],['--pr','x'],['2'],['2.1','2.2'],['--create']])assert.throws(()=>options(wrong));
});
