import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import stringWidth from 'string-width';
import {bridgeFiles} from '../src/bridge.mjs';
import {consolePart,describeWaiting,allWaiting} from '../src/bridge-state.mjs';
import {gather,readComputer} from '../src/dashboard-data.mjs';
import {box,cell} from '../src/panels.mjs';
import {capacity} from '../src/agent-capacity.mjs';
import {frame} from '../src/live-dashboard.mjs';
import {takeReadings} from '../src/system-failure.mjs';
import {workflow} from '../src/workflow.mjs';

const repo='o/game',MINUTE=60000,iso=at=>new Date(at).toISOString();
const segmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const offsetAtCells=(text,width)=>{let cells=0,offset=0;for(const {segment} of segmenter.segment(text)){if(cells>=width)break;cells+=stringWidth(segment);offset+=segment.length;}return offset;};
// Noon, so that "today" never depends on when the tests run.
const now=new Date().setHours(12,0,0,0);
function state(t){
  const dir=mkdtempSync(join(tmpdir(),'live-dashboard-')),old=process.env.DISPATCH_STATE_DIR;
  process.env.DISPATCH_STATE_DIR=dir;
  t.after(()=>{if(old===undefined)delete process.env.DISPATCH_STATE_DIR;else process.env.DISPATCH_STATE_DIR=old;rmSync(dir,{recursive:true,force:true});});
  return dir;
}
const save=(dir,file,data)=>{mkdirSync(dirname(join(dir,file)),{recursive:true});writeFileSync(join(dir,file),typeof data==='string'?data:JSON.stringify(data));};
const pull=(number,merge,{review='passed',...extra}={})=>({pr:{number,headRefOid:'a'.repeat(40),baseRefOid:'b'.repeat(40),mergeable:'MERGEABLE',headRefName:'agent/issue-'+(number-20),closingIssuesReferences:[],reviews:[],statusCheckRollup:[]},
  steps:['Tests','Review','Merge'].map(name=>({name,status:{Merge:merge,Review:review}[name]||'passed'})),...extra});
const publish=(input={},at=now)=>bridgeFiles().publishStatus(consolePart({console:'issues',repo,auto:true,readAt:at-MINUTE/2,...input}),{startedAt:iso(at),now:at});
const lines=(options={},width=73,height=40)=>frame(gather({now,...options}),width,height);
const text=(...args)=>lines(...args).join('\n');
const turn=(number,extra={})=>({id:'t'+number,pid:process.pid,kind:'agent',work:'development',bucket:'development',label:repo+' #'+number,container:'branch-valet-agent-codex',running:true,created:now-5*MINUTE,...extra});
const background=(dir,name,job,status)=>{const folder='background/'+name.repeat(36)+'/';save(dir,folder+'job.json',{repo,on:'issue',kind:'work',provider:'codex',started:now-23*MINUTE,...job});save(dir,folder+'status.json',status);};
const reading=(windows,at=now)=>({readAt:iso(at),windows});
const window=(minutes,availablePercent,resets)=>({minutes,availablePercent,usedPercent:100-availablePercent,resetsAt:iso(resets)});

test('shows what waits, with blocked work first and the titles of the export',async t=>{
  const dir=state(t);
  await publish({issues:[{number:40,labels:['agent:claude','status:in-progress'],state:{held:true,stage:'Privacy review',pending:{kind:'privacy',id:'p',items:[{},{}]}}}],pulls:[pull(61,'pending'),pull(62,'failed'),pull(63,'pending',{review:'pending'})]});
  save(dir,'export/dashboard.json',{schemaVersion:1,projects:[{repo,updatedAt:iso(now),otherPullRequests:[],issues:[
    {number:41,title:'Add a \x1b[31mlamp',pullRequests:[{number:61,mergedAt:null}],runs:[]},{number:40,title:null,pullRequests:[],runs:[]}]}]});
  const screen=text(),order=['Decide on 2 privacy findings in issue 40','Fix the conflicts of PR 62','Approve and merge PR 61 on GitHub · Add a'].map(part=>screen.indexOf(part));
  assert.ok(order[0]>0&&order[0]<order[1]&&order[1]<order[2],screen);
  assert.doesNotMatch(screen,/\x1b/,'a title cannot move the cursor');
  assert.match(screen,/ 3 open · ready 61 · conflicts 62 · 1 other/);
  assert.match(screen,/● Issues console open   ● Auto Send on   GitHub read 11:59/);
});

test('jobs come from their own files, also when the console is closed',async t=>{
  const dir=state(t);
  await publish({issues:[{number:43,labels:['agent:codex'],state:{},running:'work'},{number:45,labels:['agent:codex'],state:{},running:'work'}],pulls:[pull(63,'pending',{running:true}),pull(64,'pending',{running:true})]});
  background(dir,'a',{number:43},{pid:process.pid});workflow(repo,43).save({stage:'Implementation',updated:now});
  background(dir,'b',{number:63,on:'pr',kind:'pipeline'},{pid:process.pid,flow:{step:'tests'}});
  save(dir,'resources/jobs.json',{jobs:[turn(43,{turn:{type:'development',at:Date.now(),active:23*MINUTE,normal:45*MINUTE,activity:'active',stage:'normal',quiet:0}}),
    turn(64,{label:repo+' PR #64 review',work:'review',bucket:'review',container:'branch-valet-agent-claude',turn:{type:'review',at:Date.now(),active:50*MINUTE,normal:20*MINUTE,activity:'stuck',stage:'overdue',quiet:11*MINUTE}}),
    turn(44,{running:false,reason:'development limit'})]});
  // Issue 45 is only known to the console. Issues 43 and 44 and their PRs are not listed twice.
  let screen=text();
  assert.match(screen,/RUNNING ─+ 5 ─/);
  assert.match(screen,/Codex   issue 43  Implementation · 23 min, normal 45/);
  assert.match(screen,/Codex   PR 63     Isolated tests/);
  assert.match(screen,/RUNNING.*\n ▲ Claude  PR 64     Review · 50 min, normal 20 · no progress for 11 min/);
  assert.match(screen,/issue 44  In line: its agent has all turns of this kind taken/);
  // The console closed, and the job of issue 43 ended after that.
  background(dir,'a',{number:43},{pid:process.pid,ended:now});save(dir,'resources/jobs.json',{jobs:[]});
  screen=frame(gather({now:now+61000}),73,40).join('\n');
  assert.match(screen,/Issues console closed · PRs and waiting items as of 12:00/);
  assert.match(screen,/RUNNING ─+ 1 ─/);assert.doesNotMatch(screen,/issue 43|issue 45|working 6/);
});

test('a live console that lost GitHub does not look up to date',async t=>{
  state(t);await publish({readAt:now-30*MINUTE});
  assert.match(text(),/▲ GitHub not read since 11:30   ● Issues console open/);
});

test('usage shows what is left, a reset that passed and a limit that a run hit',async t=>{
  const dir=state(t);
  save(dir,'usage/claude.json',reading([window(300,62,now+90*MINUTE),window(10080,71.5,now+3*1440*MINUTE)]));
  save(dir,'usage/codex.json',reading([window(300,3,now-10*MINUTE)],now-60*MINUTE));
  const screen=text();
  assert.match(screen,/○ Claude  5 h 62% left until 13:30  week 72% left until \w{3} 12:00/);
  assert.match(screen,/Codex   5 h reset at 11:50, not read yet/);
  assert.match(screen,/AGENTS ─+ read Claude 12:00, Codex 11:00 ──/);
  await bridgeFiles().publishStatus({...consolePart({console:'issues',repo}),capacity:{agents:[{agent:'codex',usageLimitUntil:iso(now+30*MINUTE)}]}},{startedAt:'a',now});
  assert.match(text(),/◔ Codex   limit until 12:30/);
  assert.doesNotMatch(screen,/Copilot/);
  save(dir,'usage/copilot.json',reading([{period:'month',availablePercent:62,resetsAt:iso(now+20*1440*MINUTE),credits:{included:1500,used:570}}]));
  assert.match(text(),/● Copilot on GitHub  month █+░+ 62% left until \w{3} \d+ 12:00/);
});

test('the agents show what a console knows of their containers, dim once it closed',async t=>{
  const dir=state(t),up={agent:'running',proxy:'running'};
  const agents=capacity([{agent:'claude',state:up,auth:false},{agent:'codex',state:up,auth:true}],[]);
  await bridgeFiles().publishStatus({...consolePart({console:'issues',repo}),capacity:agents},{startedAt:'a',now});
  assert.match(text(),/▲ Claude  sign in/);assert.match(text(),/● Codex   free/);
  save(dir,'usage/claude.json',reading([window(300,62,now+90*MINUTE)]));
  assert.match(lines({},140).join('\n'),/AGENTS[\s\S]*▲ Claude  sign in · read 12:00/);
  save(dir,'resources/jobs.json',{jobs:[turn(43)]});assert.match(text(),/[⠀-⣿] Codex   working/);
  save(dir,'resources/jobs.json',{jobs:[]});
  const later=frame(gather({now:now+61000}),73,40).join('\n');
  assert.match(later,/● Codex   free at 12:00/);assert.doesNotMatch(later,/● Codex {3}free ·/);
});

test('the system shows present causes, dated Docker readings and only its own failures',t=>{
  const dir=state(t),failure=(minutes,extra)=>JSON.stringify({at:now-minutes*MINUTE,repo,on:'issue',number:37,system:true,text:'Docker did not answer in time',...extra});
  save(dir,'system/last.json',{readings:{at:now-20*MINUTE,docker:{state:'ok',memoryMiB:8000},containers:{usedMiB:2000}},failure:{at:now-30*MINUTE,docker:{state:'down'}}});
  save(dir,'system/failures.jsonl',[failure(1500),failure(50),failure(40),failure(5,{system:false,text:'A test failed'}),failure(4,{skipped:'The Mac had just woken up'})].join('\n')+'\n{half');
  const computer={at:now,diskFreeGB:3,load:[1,1,1],cores:8,pressure:1,missing:[]};
  const screen=text({computer});
  assert.match(screen,/SYSTEM ─+\n ▲ The Mac has 3.0 GB of disk left *\n   disk 3 GB free · Docker memory 25% used \(11:40\)/);
  assert.match(screen,/▲ Last failure 11:20 · issue 37 · 2 in an hour *\n   Docker did not answer in time/);
  assert.match(text(),/SYSTEM ─+\n ○ checking/);
});

test('a merge counts once and only today, and a run too',t=>{
  const dir=state(t),pr={number:50,mergedAt:iso(now-60*MINUTE)},run={on:'pr',number:50,kind:'fix',started:iso(now-90*MINUTE),ended:iso(now-80*MINUTE)};
  save(dir,'export/dashboard.json',{schemaVersion:1,projects:[{repo,updatedAt:iso(now-60*MINUTE),issues:[1,2].map(number=>({number,title:'x',pullRequests:[pr,{number:49,mergedAt:iso(now-1440*MINUTE)}],runs:[run]})),otherPullRequests:[]}]});
  assert.match(text(),/TODAY ─+ as of 11:00 ──\n 1 PR merged · 1 run finished/);
});

test('several projects say which one each line is about',async t=>{
  state(t);await publish({pulls:[pull(61,'pending')]});await publish({repo:'o/tool',pulls:[pull(7,'failed')]});
  const screen=text();
  assert.match(screen,/2 projects/);assert.match(screen,/game: Approve and merge PR 61/);assert.match(screen,/tool: Fix the conflicts of PR 7/);
  assert.match(screen,/ready game 61 · conflicts tool 7/);
});

test('it fits, and the most important lines stay',async t=>{
  const dir=state(t);
  await publish({pulls:Array.from({length:12},(_,i)=>pull(61+i,'pending'))});
  save(dir,'resources/jobs.json',{jobs:[1,2,3,4].map(number=>turn(number))});
  save(dir,'system/failures.jsonl',JSON.stringify({at:now,system:true,text:'x '.repeat(200)})+'\n');
  save(dir,'usage/claude.json',reading([window(300,62,now+90*MINUTE)]));
  for(const [width,height] of [[80,24],[60,11],[40,9],[200,60],[20,5]]){
    const found=lines({},width,height);
    assert.ok(found.length<=height,height+' rows');for(const line of found)assert.ok(stringWidth(line)<=width,line);
  }
  const small=text({},80,10);
  assert.match(small,/WAITING ON YOU ─+ 12 · \d+ more/);assert.match(small,/Approve and merge/);assert.match(small,/Last failure/);assert.match(small,/RUNNING ─+ 4 · 3 more/);
  assert.match(text({},80,40),/Approve and merge PR 72/);
});

// Emoji joined into one, a flag, a skin tone, accents in one or two parts, wide characters,
// text from right to left, an endless word and control characters.
const HARD=['Família 👨‍👩‍👧‍👦 ❤️ 👍🏽','Bandera 🇦🇷 señal','e\u0301e\u0301 niño ñandú Ünïcödé','地図に天気を表示する機能を追加してください、入口にランプを追加','\u202eشكرا\u202c שלום','x'.repeat(300),'a\tb\n\x1b[31mc\u200b\u200d','1️⃣ ゙','Ok'];
const base=(title,extra={})=>({now,errors:[],titleOf:()=>title,consoles:[{repo,console:'issues',open:true,heard:now,autoSend:true,githubReadAt:now}],
  waiting:[['issue',40,'decide on 2 privacy findings in issue 40'],['pr',62,'fix the conflicts of PR 62'],['pr',61,'approve and merge PR 61 on GitHub']].map(([on,number,text])=>({repo,on,number,text})),
  running:[{repo,on:'issue',number:43,agent:'codex',step:'Implementation',turn:{activeMinutes:23,normalMinutes:45}},{repo,on:'pr',number:64,agent:'claude',step:title,turn:{activeMinutes:50,normalMinutes:20,activity:'stuck',minutesSinceActivity:11}},{repo,on:'issue',number:44,agent:'codex',inLine:'its agent has all turns of this kind taken'}],
  pulls:{total:80,ready:Array.from({length:40},(_,i)=>({repo,number:100+i})),conflicts:[{repo,number:62}],working:[{repo,number:64}],others:38},
  system:{causes:['The Mac has 3.0 GB of disk left'],dockerCauses:['The containers use 95% of the memory of Docker'],computer:{diskFreeGB:3,load:[1,9,1],cores:8,pressure:4},docker:{at:now,docker:{memoryMiB:8000},containers:{usedMiB:7600}},failure:{at:now,on:'issue',number:37,text:title},lastHour:2},
  agents:['claude','codex','copilot'].map(agent=>({agent,readAt:iso(now),windows:agent==='copilot'?[{period:'month',availablePercent:.4,resetsAt:iso(now+20*1440*MINUTE)}]:[window(300,100,now-MINUTE),window(10080,14,now+4*1440*MINUTE)]})),
  today:{updatedAt:now-60*MINUTE,merged:12,runs:140},...extra});

test('no text leaves its box, whatever the titles say',()=>{
  for(const title of HARD)for(const width of [120,121,133,160,200])for(const height of [22,26,30,50]){
    const found=frame(base(title),width,height),boxes=found.slice(1).filter(line=>/^[╭│╰]/.test(line));
    assert.ok(found.length<=height);assert.ok(boxes.length>=12,'it has boxes at '+width+'x'+height+'\n'+found.join('\n'));
    const right=Math.min(60,Math.floor(width*.375)),left=width-right-1;
    for(const line of found)assert.equal(stringWidth(line),width,line);
    for(const line of boxes){
      // Cut by cells at the place where the second box starts.
      const at=offsetAtCells(line,left);
      assert.match(line.slice(0,at),/[╮│╯]$/,line);assert.match(line.slice(at),/^ [╭│╰].*[╮│╯]$/,line);
    }
  }
});

test('a narrower terminal has the system and the usage side by side, under what waits for you',()=>{
  for(const title of HARD)for(const width of [74,75,80,97,119])for(const height of [22,24,30,34,50]){
    const found=frame(base(title),width,height),place='\n'+width+'x'+height+'\n'+found.join('\n');
    assert.ok(found.length<=height,place);
    for(const line of found)assert.equal(stringWidth(line),width,place);
    const start=found.findIndex(line=>/^╭─ SYSTEM ─+╮ ╭─ AGENTS ─+╮$/.test(line)),end=found.findIndex((line,i)=>i>start&&/^╰─+╯ ╰─+╯$/.test(line)),split=found[start].indexOf('╮')+1;
    assert.ok(found.findIndex(line=>/^╭─ WAITING ON YOU/.test(line))<start&&end>start,place);
    found.slice(2).forEach((line,i)=>{
      if(!line.trim())return;
      assert.match(line,/^[╭│╰].*[╮│╯]$/,place);
      if(i+2<=start||i+2>=end)return;
      const at=offsetAtCells(line,split);
      assert.match(line.slice(0,at),/│$/,place);assert.match(line.slice(at),/^ │/,place);
    });
  }
  // With room there is an empty row between the boxes, and the numbers of the usage are whole.
  const calm=base('Ok',{system:{...base('Ok').system,causes:[],dockerCauses:[]}}),screen=frame(calm,80,40).join('\n');
  assert.equal(screen.match(/\n +\n╭/g).length,4);assert.match(screen,/week  █░░░ 14% left until \w{3} 12:00/);assert.match(screen,/PRs ─+ as of 11:00: 12 PRs merged · 140 runs finished ─╮/);
  assert.match(frame(calm,74,40).join('\n'),/week  14% left until \w{3} 12:00 │/);
});

test('what needs you is never what gets cut',()=>{
  for(const title of HARD)for(const [width,height] of [[120,24],[120,40],[160,50],[80,40]]){
    const screen=frame(base(title),width,height).join('\n');
    for(const part of [/▸ Decide on 2 privacy findings in issue 40/,/▸ Fix the conflicts of PR 62/,/▸ Approve and merge PR 61 on GitHub/,/▲ Claude  PR 64 .*no progress for 11 min/,/▲ The Mac has 3\.0 GB of disk left/,/▲ The containers use 95% of the/,/Docker \(12:00\)/,/conflicts 62/,/<1% left/])assert.match(screen,part);
  }
  // Several projects with long names, in a narrow terminal: the action goes on in the next row.
  const long={...base(''),consoles:[1,2].map(n=>({repo:'o/a-project-with-a-long-name-'+n,console:'issues',open:true,heard:now}))};
  long.waiting=[{repo:long.consoles[0].repo,on:'pr',number:61,text:'approve and merge PR 61 on GitHub'}];
  assert.match(frame(long,44,40).join('\n'),/a-project-with-a-long-name-1: Approve[\s\S]*PR 61 on[\s\S]*GitHub/);
});

test('a small terminal has rules in place of boxes, and work that is stuck stays first',()=>{
  const has=(width,height)=>/╭/.test(frame(base('Ok'),width,height).join('\n'));
  assert.equal(has(73,40),false);assert.equal(has(74,40),true);assert.equal(has(120,40),true);assert.equal(has(160,12),false);assert.equal(has(80,12),false);
  const running=[...Array.from({length:20},(_,i)=>({repo,on:'issue',number:i+1,agent:'codex',step:'Implementation',started:now})),base('').running[1]];
  for(const [width,height] of [[120,24],[80,24]]){
    const screen=frame(base('',{running}),width,height).join('\n');
    assert.match(screen,/RUNNING ─+ 21 · \d+ more ─/);assert.match(screen,/▲ Claude  PR 64/);
  }
});

test('in one column an empty row separates the parts, unless that hides what matters',()=>{
  const calm={...base('Ok').system,causes:[],dockerCauses:[],failure:undefined},two=base('Ok').agents.slice(0,2);
  const look=(width,height,extra={})=>frame(base('Ok',{system:calm,agents:two,...extra}),width,height);
  const spaced=found=>{const rules=found.flatMap((line,i)=>/^── /.test(line)?[i]:[]);return rules.every(i=>!found[i-1].trim())&&rules.length;};
  assert.equal(spaced(look(73,40)),6);
  // In 80 x 24 the least important part goes, and not the empty rows.
  const usual=look(73,24);
  assert.equal(spaced(usual),5);assert.doesNotMatch(usual.join('\n'),/TODAY/);assert.match(usual.join('\n'),/3 ──[\s\S]*PR 61 on GitHub/);
  // Without room for that, every row says something.
  const small=look(73,14);
  assert.equal(spaced(small),false);assert.ok(small.slice(2).every(line=>line.trim()));assert.ok(small.length<=14);
  assert.match(small.join('\n'),/WAITING ON YOU[\s\S]*SYSTEM[\s\S]*RUNNING/);
});

test('the borders are placed by column in a real terminal',()=>{
  assert.deepEqual(box({title:'A',right:3},[[['👨‍👩‍👧']]],16,1,20),['\x1b[20G╭─ A ────── 3 ─╮','\x1b[20G│ 👨👩👧      \x1b[34G │','\x1b[20G╰──────────────╯']);
  assert.equal(cell([['one '],['two three']],8),'one two…');assert.equal(cell([['地図地']],4),'地… ');assert.equal(cell([['ok']],0).length<=1,true);
});

test('nothing, damaged files and unknown kinds never stop it',async t=>{
  const dir=state(t);
  assert.match(text(),/No Issues console has been opened yet/);assert.match(text(),/No agent is working/);
  await publish({pulls:[pull(61,'pending')]});
  const file=join(dir,'bridge/out/status.json'),status=JSON.parse(readFileSync(file,'utf8'));
  status.consoles[0].waitingOnYou=[{waitId:'1',kind:'of-next-year',on:'pr',number:61,issue:41}];writeFileSync(file,JSON.stringify(status));
  assert.match(text(),/Look at PR 61 in the Issues console/);
  assert.equal(describeWaiting(allWaiting(status.consoles,now)[0]),'look at PR 61 in the Issues console');
  for(const name of ['bridge/out/status.json','resources/jobs.json','export/dashboard.json','system/last.json','usage/claude.json'])save(dir,name,'{bad');
  const screen=text();
  assert.match(screen,/WAITING ON YOU ─+\n ▲ could not be read/);assert.match(screen,/RUNNING ─+\n ▲ could not be read/);assert.match(screen,/Codex   no usage read yet/);
});

test('it writes nothing',async t=>{
  const dir=state(t);await publish({pulls:[pull(61,'pending')]});background(dir,'a',{number:43},{pid:process.pid});
  const all=()=>readdirSync(dir,{recursive:true,withFileTypes:true}).map(item=>join(item.parentPath,item.name)+(item.isFile()?createHash('md5').update(readFileSync(join(item.parentPath,item.name))).digest('hex'):'')).sort();
  const before=all();text();assert.deepEqual(all(),before);
});

test('the readings of the dashboard never run Docker',async()=>{
  const ran=[],run=async(file)=>{ran.push(file);return {stdout:/vm_stat/.test(file)?'(page size of 16384 bytes)\nSwapouts: 5.':'1'};};
  const found=await readComputer(options=>takeReadings({...options,run,gap:0,platform:'darwin'}));
  assert.deepEqual([...new Set(ran)].sort(),['/usr/bin/vm_stat','/usr/sbin/sysctl']);
  assert.equal(found.pressure,1);assert.ok(found.diskFreeGB>0);assert.deepEqual(found.missing,[]);
});
