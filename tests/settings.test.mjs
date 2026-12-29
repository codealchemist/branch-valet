import {execFileSync} from 'node:child_process';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULTS,agentsFor,combine,parsePersonal,parseShared} from '../src/settings.mjs';
import {extraDomains} from '../src/network.mjs';
import {readRepository,repositoryFolder,updateRepository} from '../src/repositories.mjs';

const own=data=>parsePersonal(JSON.stringify(data),'config.json');
const shared=data=>parseShared(JSON.stringify(data));

test('without files, the settings are the defaults and all agents are used',()=>{
  const all=combine(parseShared('').shared,parsePersonal(''));
  assert.deepEqual({...all,labels:undefined},{...DEFAULTS,labels:undefined});
  assert.deepEqual(all.labels,[]);
  assert.deepEqual(agentsFor('o/r',parsePersonal('')),['claude','codex','copilot']);
  assert.equal('autoDispatch' in DEFAULTS,false);
});

test('a repository cannot open the network, turn on Auto Send or change other settings',()=>{
  const {shared:result,problems}=shared({network:{allow:['evil.com']},autoSend:true,agentCommands:{},labels:[{name:'area:ui',color:'2da44e',description:'Screens.'},{name:'a,b'}],agents:{review:1,development:99},models:{light:{codex:{model:'m; rm',effort:'low'}},deep:{claude:{model:'opus',effort:'high'}}}});
  assert.deepEqual(result,{labels:[{name:'area:ui',color:'2DA44E',description:'Screens.'}],models:{deep:{claude:{model:'opus',effort:'high'}}},agents:{review:1}});
  assert.equal(problems.length,6);
  assert.match(problems[0],/"network" is not a setting that a repository can have/);
  assert.match(parseShared('{').problems[0],/not valid JSON/);
});

test('personal settings win, and the lower limit of agents counts',()=>{
  const all=combine(shared({agents:{review:3,development:1},models:{deep:{claude:{model:'team',effort:'high'}}}}).shared,
    own({maxIssues:50,resources:{workers:{agent:{review:2,development:4}}}}));
  assert.deepEqual([all.maxIssues,all.resources.workers.agent.review,all.resources.workers.agent.development,all.models.deep.claude.model],[50,2,1,'team']);
  assert.equal(combine(shared({models:{deep:{claude:{model:'team',effort:'high'}}}}).shared,own({models:{deep:{claude:{model:'mine'}}}})).models.deep.claude.model,'mine');
});

test('a mistake in the personal file stops with its reason',()=>{
  for(const [data,reason] of [[{maxIsues:1},/no setting "maxIsues"/],[{maxIssues:'1'},/must be a number/],[{agentCommands:{}},/cannot be changed/],[{agents:['gemini']},/must be a list of/],
    [{network:{allow:['api.github.com']}},/agents cannot reach api.github.com/],[{network:{allow:['*.com']}},/not a domain/],[{updates:{checkHours:0.1}},/checkHours/]])
    assert.throws(()=>own(data),reason);
  assert.equal(own({updates:{checkHours:0}}).updates.checkHours,0);
});

test('agents are chosen for all repositories or for one',()=>{
  const choice=own({agents:['copilot','claude'],repositories:{'O/Game':{agents:['codex']}}});
  assert.deepEqual([agentsFor('o/r',choice),agentsFor('o/game',choice)],[['claude','copilot'],['codex']]);
});

test('other addresses for agents leave out the ones that are always allowed',()=>{
  assert.deepEqual(extraDomains(own({network:{allow:['API.example.com','claude.ai']}})),['api.example.com']);
});

test('each repository keeps its own Auto Send, off at first',t=>{
  const root=mkdtempSync(join(tmpdir(),'repositories-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert.equal(readRepository('o/a',root).autoSend,false);
  updateRepository('o/a',{autoSend:true},root);updateRepository('O/A',{accepted:5},root);
  assert.deepEqual([readRepository('o/a',root).autoSend,readRepository('o/a',root).accepted,readRepository('o/b',root).autoSend],[true,5,false]);
  assert.throws(()=>repositoryFolder('../x/y',root),/owner\/repository/);
});

test('the images keep their mark in another folder, and change with the content',t=>{
  const root=mkdtempSync(join(tmpdir(),'fingerprint-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const text=readFileSync(new URL('../tools/agent-sandbox/bin/agent-runtime.sh',import.meta.url),'utf8').match(/^source_fingerprint\(\).*$/m)[0];
  const mark=dir=>execFileSync('sh',['-c',text+'\nsource_fingerprint "$1" Dockerfile clis python container agents','sh',dir],{encoding:'utf8'});
  const source=fileURLToPath(new URL('../tools/agent-sandbox',import.meta.url)),copy=join(root,'other place');
  mkdirSync(copy);for(const name of ['Dockerfile','clis','python','container','agents'])cpSync(join(source,name),join(copy,name),{recursive:true});
  assert.equal(mark(copy),mark(source));
  writeFileSync(join(copy,'Dockerfile'),'FROM x\n');
  assert.notEqual(mark(copy),mark(source));
});
