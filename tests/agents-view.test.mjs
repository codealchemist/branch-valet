import test from 'node:test';
import assert from 'node:assert/strict';
import {stripVTControlCharacters as plain} from 'node:util';
import {agentMark,agentsKey,agentsLine,agentsLines,agentsMenu} from '../src/agents-view.mjs';
import {cellWidth} from '../src/dashboard.mjs';

const now=new Date().setHours(12,0,0,0),HOUR=3600000,up={agent:'running',proxy:'running'};
const left=(...all)=>({readAt:new Date(now).toISOString(),windows:all.map(([minutes,availablePercent,hours=1])=>({minutes,availablePercent,resetsAt:new Date(now+hours*HOUR).toISOString()}))});
const agent=(name,extra={})=>({id:name.toLowerCase(),name,state:up,auth:true,...extra});
const four=[agent('Claude',{working:true,usage:left([300,62],[10080,71])}),agent('Codex',{usage:left([300,14.4])}),agent('Grok',{auth:false}),agent('Gemini',{state:{agent:'exited'},usage:left([300,80])})];
const line=(agents,width,more={})=>plain(agentsLine(agents,{width,button:{shortcut:'a'},now,...more})).replace(/[⠀-⣿]/g,'*');

test('each state has its own symbol, and the first that applies wins',()=>{
  const mark=extra=>{const {symbol,text,urgent}=agentMark(agent('Codex',extra),now);return [symbol.replace(/[⠀-⣿]/,'*'),text,urgent].join(' ');};
  assert.equal(mark(),'● free false');assert.equal(mark({working:true}),'* working false');
  assert.equal(mark({state:{agent:'exited',proxy:'exited'},auth:false}),'○ stopped false','nobody knows the sign-in of a stopped one');
  assert.equal(mark({state:undefined}),'○ checking false');
  assert.equal(mark({auth:false,working:true}),'▲ sign in true');
  assert.equal(mark({state:{...up,outdated:true}}),'▲ outdated true');
  assert.equal(mark({state:{agent:'running',proxy:'exited'}}),'▲ half running true');
  assert.equal(mark({state:{agent:'unknown'}}),'▲ no answer true');
  assert.equal(mark({state:{...up,other:'o/other'},held:true}),'▲ not yours true');
  assert.equal(mark({state:{...up,operation:'stopping'},auth:false}),'* stopping false');
  assert.equal(mark({until:now+HOUR,working:true}),'◔ limit false');assert.equal(mark({until:now-1}),'● free false');
  assert.equal(mark({github:true,state:undefined}),'● on GitHub false');
});

test('without room the line loses all the percentages, and then the agents that need nothing',()=>{
  const whole='  [a] Agents (% left)   * Claude 62%   ● Codex 14%   ▲ Grok   ○ Gemini 80%';
  assert.equal(line(four,120),whole);assert.equal(line(four,cellWidth(whole)),whole);
  const names='  [a] Agents   * Claude   ● Codex   ▲ Grok   ○ Gemini';
  assert.equal(line(four,cellWidth(whole)-1),names,'all of them at once');
  assert.equal(line(four,cellWidth(names)),names);
  assert.equal(line(four,cellWidth(names)-1),'  [a] Agents   ▲ Grok   * Claude   ● Codex  +1 more');
  assert.equal(line(four,30),'  [a] Agents   ▲ Grok  +3 more');
  assert.match(line(four,120,{blender:'IDLE'}),/80% {3}Blender · IDLE$/);
  assert.equal(line(four.slice(2,3),80),'  [a] Agents   ▲ Grok','no percentage, no title for it');
  assert.equal(line(four,120,{button:undefined}),'  Agents (% left)   * Claude 62%   ● Codex 14%   ▲ Grok   ○ Gemini 80%');
  for(let width=10;width<130;width++)assert.ok(cellWidth(line(four,width,{blender:'IDLE'}))<=width,width);
});

test('a window that started again after the reading does not count',()=>{
  assert.equal(line([agent('Codex',{usage:left([300,3,-1],[10080,40])})],80),'  [a] Agents (% left)   ● Codex 40%');
  assert.equal(line([agent('Codex',{usage:left([300,3,-1])})],80),'  [a] Agents   ● Codex');
  assert.equal(line([agent('Codex',{usage:left([300,.3])})],80),'  [a] Agents (% left)   ● Codex <1%');
});

test('the list says what each agent does, what is left and what to do',()=>{
  const list=four.map((item,i)=>i?item:{...item,tasks:['#57 · Tests · 12:04','PR #61 · review']});
  const lines=(at,width=100)=>agentsLines(list,at,width,now).map(text=>plain(text).replace(/[⠀-⣿]/g,'*').trimEnd());
  assert.match(lines(0)[0],/^>1 \* Claude +working +#57 · Tests · 12:04 \+1 +62% left$/);
  assert.match(lines(0)[2],/^ 3 ▲ Grok +sign in +not reported$/);
  assert.deepEqual(lines(0).slice(5),['Claude','Works on #57 · Tests · 12:04','Works on PR #61 · review','5 h     62% left   until 13:00','week    71% left   until 13:00','Read at 12:00']);
  assert.deepEqual(lines(2).slice(5),['Grok','It is not signed in. Open it, then 6.','It did not report its usage.']);
  for(const width of [20,40,72])for(const text of agentsLines(list,0,width,now).slice(0,4))assert.ok(cellWidth(plain(text))<=width,width+' '+plain(text));
  assert.match(agentsLines([],0,80)[0],/branch-valet setup/);
});

test('a gives the list the whole screen and then closes it, and numbers open an agent',()=>{
  const view={at:0,full:false},done=[],list=[...four,{id:'copilot',name:'Copilot',github:true}],press=k=>agentsKey(view,k,list,{open:id=>done.push(id),close:()=>done.push('close')});
  assert.ok(press('a'));assert.deepEqual([view.full,done],[true,[]]);press('a');assert.deepEqual(done,['close']);
  press('\x1b[B');press('j');press('k');assert.equal(view.at,1);
  press('3');assert.deepEqual([view.at,done.at(-1)],[2,'grok']);
  press('5');assert.deepEqual([view.at,done.length],[4,2],'Copilot has no menu');
  assert.ok(press('9'),'a number never changes the view');press('\x1b[B');assert.equal(view.at,4);
  assert.equal(press('q'),false);assert.equal(press('\r'),false,'Enter is for the menu');
  const [open]=agentsMenu(list,view,{open(){},full(){}});assert.ok(open.disabled);assert.match(open.reason,/works on GitHub/);
});
