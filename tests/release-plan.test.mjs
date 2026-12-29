import test from 'node:test';
import assert from 'node:assert/strict';
import {addEntry,changelogEntry,chooseLevel,chosenIn,commitSignal,compareVersions,entryOf,listedIn,nextVersion,parseConfig,parseNotes,parseSummary,plainText,releaseBody,signal} from '../src/release-plan.mjs';

const pr=(change={})=>({number:1,title:'A change',labels:[],issues:[],messages:[],...change}),issue=(...labels)=>({number:9,labels});
const level=change=>signal(pr(change))?.level;

test('the level comes from the release label, then the commit type, then the issue',()=>{
  assert.equal(level({labels:['release:patch'],title:'feat!: x',issues:[issue('enhancement')]}),'patch');
  assert.equal(level({issues:[issue('release:major','bug')]}),'major');
  assert.equal(level({labels:['release:none'],issues:[issue('enhancement')]}),'none');
  assert.equal(level({title:'feat(map): x',issues:[issue('bug')]}),'minor');
  assert.equal(level({title:'fix!: x'}),'major');
  assert.equal(level({messages:['Work\n\nBREAKING CHANGE: saves are gone','More']}),'major');
  assert.equal(level({messages:['feat: a','fix: b']}),'minor');
  assert.equal(level({messages:['feat: a','Something else']}),undefined,'one typed commit does not speak for the others');
  assert.equal(level({issues:[issue('bug','enhancement')]}),'patch','enhancement comes last, GitHub offers it for any work');
  assert.equal(level({issues:[issue('cleanup')]}),'none');
  assert.equal(signal(pr({issues:[issue('cleanup')]})).kind,'maintenance');
  assert.equal(level({issues:[issue('status:done','constructor')]}),undefined);
  assert.equal(signal(pr({labels:['balance']}),parseConfig('{"labels":{"balance":"minor"}}').labels).level,'minor');
  assert.deepEqual(['feat: x','docs: x','chore!: x','Plain words'].map(text=>commitSignal(text).level),['minor','none','major','patch']);
});

test('the type gives the section and a release label only the level',()=>{
  const of=(change,labels)=>{const {type,level,kind}=signal(pr(change),labels)||{};return [type,level,kind];};
  assert.deepEqual(of({labels:['type:docs'],title:'feat: x',issues:[issue('type:feature')]}),['docs','none','maintenance']);
  assert.deepEqual(of({title:'feat: x',issues:[issue('type:chore','enhancement')]}),['chore','none','maintenance']);
  assert.deepEqual(of({issues:[issue('type:docs'),issue('type:refactor'),issue('type:fix')]}),['fix','patch','fix']);
  assert.match(signal(pr({issues:[issue('type:docs'),issue('type:fix')]})).why,/several types, so type:fix on its issues/);
  assert.deepEqual(of({messages:['docs: a','perf: b']}),['fix','patch','fix']);
  assert.deepEqual(of({labels:['release:patch'],issues:[issue('type:refactor')]}),['refactor','patch','maintenance']);
  assert.deepEqual(of({labels:['release:major','type:chore']}),['chore','major','breaking']);
  assert.deepEqual(of({title:'refactor!: x',labels:['release:minor']}),['refactor','minor','maintenance'],'a release label says otherwise');
  assert.deepEqual(of({labels:['release:none']}),[undefined,'none',undefined],'the section is still missing');
  assert.deepEqual(of({issues:[issue('Documentation')]}),['docs','none','maintenance']);
  // The levels that a project gives to its labels stay.
  assert.deepEqual(of({issues:[issue('cleanup')]},{cleanup:'patch'}),['refactor','patch','maintenance']);
  assert.deepEqual(of({title:'fix: x',issues:[issue('cleanup')]},{cleanup:'minor'}),['fix','patch','fix']);
});

test('the sections of a release that had them wrong',()=>{
  // v1.3.0 of the game: cleanup next to enhancement, and two pull requests without a label.
  const section=change=>signal(pr(change))?.kind;
  assert.equal(section({title:'Split the main file into modules',issues:[issue('enhancement','cleanup')]}),'maintenance');
  assert.equal(section({title:'Plan the second epic'}),undefined,'the agent proposes docs, not a level that means fix');
  assert.equal(section({title:'Plan the second epic',labels:['type:docs']}),'maintenance');
  assert.equal(section({title:'Update the tools',labels:['type:chore']}),'maintenance');
  assert.equal(section({title:'A new enemy',issues:[issue('enhancement')]}),'feature');
});

test('the highest level decides, and before 1.0.0 a breaking change is minor',()=>{
  const prs=['patch','minor','none'].map(level=>({level}));
  assert.equal(chooseLevel({version:'1.2.3',prs}).level,'minor');
  assert.equal(chooseLevel({version:'1.2.3',prs,others:[{level:'major'}]}).level,'major');
  assert.equal(chooseLevel({version:'0.4.0',prs:[{level:'major'}]}).level,'minor');
  assert.equal(chooseLevel({version:'0.4.0',prs,forced:'major'}).level,'major');
  assert.equal(chooseLevel({version:'1.0.0',prs:[{level:'none'}]}).level,undefined);
  assert.deepEqual(['major','minor','patch'].map(level=>nextVersion('1.2.3',level)),['2.0.0','1.3.0','1.2.4']);
  assert.ok(compareVersions('1.10.0','1.9.9')>0);
});

test('the settings of a project are checked',()=>{
  assert.deepEqual(parseConfig('').labels,{});
  for(const [text,error] of [['{',/not valid JSON/],['{"labels":{"x":"huge"}}',/must be major/],['{"start":"--all"}',/must be a commit/],['{"deploy":"a\\nb"}',/one line/]])assert.throws(()=>parseConfig(text),error);
});

test('text of others notifies nobody, closes nothing and brings no Markdown',()=>{
  const text=plainText('Fixes #12, thanks @dana [here](https://evil.example/x) <img src=x> `a` **b** GH-4 mail me@example.com\n## Title',300);
  assert.doesNotMatch(text,/#\d|@\w|https?:|[<>`*]|GH-\d|example\.com/);
  assert.equal(plainText('x'.repeat(50),10).length,10);
});

const entry=changelogEntry({repo:'o/r',version:'1.1.0',date:'2026-12-28',summary:'What it is about.',others:[{sha:'a'.repeat(40),subject:'Direct work'}],prs:[
  {number:7,title:'New goals',issues:[issue()],kind:'feature',line:'Goals are easier to see.'},{number:8,title:'Fix it',issues:[],kind:'fix',line:'It works.'}]});
test('an entry has the summary first, then each pull request with its issues',()=>{
  assert.match(entry,/^## v1\.1\.0 \(2026-12-28\)\n\nWhat it is about\.\n\n### Features\n\n- \*\*New goals\*\* \(PR \[#7\]\(https:\/\/github\.com\/o\/r\/pull\/7\), issue \[#9\]\(https:\/\/github\.com\/o\/r\/issues\/9\)\): Goals are easier to see\.\n\n### Fixes/);
  assert.match(entry,/### Other commits\n\n- Direct work \(\[aaaaaaa\]/);
});

test('the changelog keeps the text above and below, and gives back one version',()=>{
  const first=addEntry('',entry,'1.1.0');
  assert.match(first,/^# Changelog\n/);
  const old='# Notes\n\nMy introduction.\n\n## [1.0.0] - 2026-01-01\n\nFirst.\n',both=addEntry(old,entry,'1.1.0');
  assert.ok(both.startsWith('# Notes\n\nMy introduction.\n\n## v1.1.0'));
  assert.ok(both.endsWith('## [1.0.0] - 2026-01-01\n\nFirst.\n'));
  assert.equal(entryOf(both,'1.0.0'),'First.');
  assert.ok(entryOf(both,'1.1.0').startsWith('What it is about.')&&!entryOf(both,'1.1.0').includes('First.'));
  assert.equal(entryOf(both,'1.1'),'');
  assert.throws(()=>addEntry(both,entry,'1.1.0'),/already has an entry/);
});

test('the description does not discuss single levels, and never closes an issue',()=>{
  const prs=[{number:7,level:'minor',why:'label enhancement',doubt:'major',reason:'Old saves stop loading.'},{number:8,level:'patch',guessed:true}];
  const body=releaseBody({entry,previous:'1.0.0',version:'1.1.0',level:'minor',why:'1 pull request at this level',prs,checks:'fine'});
  assert.doesNotMatch(body,/agent|Old saves/);
  assert.deepEqual(listedIn(body),[7,8]);
  assert.doesNotMatch(body,/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):? (?:\[?#|https?:)/i);
  assert.equal(chosenIn(body),undefined);
  const chosen=releaseBody({entry,previous:'1.0.0',version:'1.2.0',level:'minor',why:'x',prs,checks:'fine',chosen:true});
  assert.match(chosen,/1\.0\.0 → 1\.2\.0\*\*, the version that you chose\. The changes alone would make it 1\.1\.0 \(minor\)/);
  assert.deepEqual([chosenIn(chosen),listedIn(chosen)],['1.2.0',[7,8]]);
  const long=releaseBody({entry:entry+('- line\n').repeat(20000),previous:'1.0.0',version:'1.1.0',level:'minor',why:'x',prs,checks:'fine'});
  assert.ok(long.length<65536&&/The rest is in/.test(long));assert.deepEqual(listedIn(long),[7,8]);
});

test('notes must cover every pull request once and no others',()=>{
  const item=(number,change={})=>({number,line:'Text',type:'feature',breaking:false,reason:'r',...change}),answer=prs=>'Here it is:\n'+JSON.stringify({prs});
  assert.equal(parseNotes(answer([item(1),item(2)]),[1,2]).size,2);
  assert.throws(()=>parseNotes(answer([item(1)]),[1,2]),/left out PR 2/);
  for(const prs of [[item(1),item(3)],[item(1),item(1)],[item(1,{type:'huge'}),item(2)],[item(1,{breaking:'no'}),item(2)],[item(1,{line:' '}),item(2)]])assert.throws(()=>parseNotes(answer(prs),[1,2]),/wrong or repeated/);
  assert.throws(()=>parseNotes('no',[1]),/readable/);
  assert.equal(parseSummary('{"summary":["One.","Two @x."]}'),'One.\n\nTwo x.');
  assert.throws(()=>parseSummary('{"summary":[]}'),/did not write/);
});
