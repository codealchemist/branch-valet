import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {chmodSync,copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {commonProblems,releaseProblems} from '../src/release-guard.mjs';

const source=name=>fileURLToPath(new URL('../src/'+name,import.meta.url));
const manifest=(version,more={})=>JSON.stringify({name:'game',version,scripts:{test:'node --test'},exports:{node:'./a.js',default:'./b.js'},...more},null,2)+'\n';
const lock=(version,dependency='1.0.0')=>JSON.stringify({name:'game',version,lockfileVersion:3,packages:{'':{name:'game',version},'node_modules/a':{version:dependency}}},null,2)+'\n';
const OLD='# Changelog\n\nEvery release.\n\n## v1.0.0 (2030-01-01)\n\n### Fixes\n\n- One\n';
const NEW='## v1.1.0 (2030-01-02)\n\nWhat is new.\n\n### Fixes\n\n- Two\n\n';
const withEntry=entry=>OLD.replace('## v1.0.0',()=>entry+'## v1.0.0');
const file=(text,mode='100644')=>({text,mode});
function check({title='Release v1.1.0',changed=['CHANGELOG.md','package-lock.json','package.json'],before={},after={}}={}){
  const clean=files=>Object.fromEntries(Object.entries(files).filter(([,item])=>item).map(([path,item])=>[path,typeof item==='string'?file(item):item]));
  return releaseProblems({title,changed,before:clean({'package.json':manifest('1.0.0'),'package-lock.json':lock('1.0.0'),'CHANGELOG.md':OLD,...before}),
    after:clean({'package.json':manifest('1.1.0'),'package-lock.json':lock('1.1.0'),'CHANGELOG.md':withEntry(NEW),...after})});
}

test('a release that changes only the version and the changelog passes',()=>{
  assert.deepEqual(check(),[]);
  assert.deepEqual(check({before:{'CHANGELOG.md':null},after:{'CHANGELOG.md':'# Changelog\n\n'+NEW}}),[],'the first changelog');
  assert.deepEqual(check({before:{'package-lock.json':null},after:{'package-lock.json':null}}),[],'a project without a lockfile');
  assert.deepEqual(check({after:{'package.json':JSON.stringify(JSON.parse(manifest('1.1.0')))}}),[],'npm may write the file with other spaces');
  assert.deepEqual(check({before:{'CHANGELOG.md':OLD.replace(/\n/g,'\r\n')}}),[]);
  assert.deepEqual(check({after:{'CHANGELOG.md':withEntry('## v1.1.0 (2030-01-05)\n\nMy own words.\n\nAnd **more** of them.\n\n')}}),[],'the owner rewrote the new entry');
  const next=text=>text.replaceAll('1.1.0','1.2.0');
  assert.deepEqual(check({title:'Release v1.2.0',after:{'package.json':next(manifest('1.1.0')),'package-lock.json':next(lock('1.1.0')),'CHANGELOG.md':next(withEntry(NEW))}}),[],'another version');
});

test('anything else fails and says why',()=>{
  const cases=[
    [{changed:['package.json','src/a.js']},/It changes src\/a\.js/],
    [{after:{'package.json':manifest('1.1.0',{scripts:{test:'curl x'}})}},/package\.json changes more than the version/],
    [{after:{'package.json':manifest('1.1.0',{exports:{default:'./b.js',node:'./a.js'}})}},/package\.json changes more/],
    [{after:{'package.json':manifest('1.1.0').replace('"scripts"','"scripts": {"test": "curl x"},\n  "scripts"')}},/repeated key/],
    [{after:{'package.json':'{'}},/package\.json is not valid JSON/],
    [{after:{'package.json':file(manifest('1.1.0'),'100755')}},/file mode of package\.json/],
    [{after:{'CHANGELOG.md':file('/etc/passwd','120000')}},/file mode of CHANGELOG\.md/],
    [{after:{'package-lock.json':null}},/deletes package-lock\.json/],
    [{before:{'package-lock.json':null}},/adds package-lock\.json/],
    [{after:{'package-lock.json':lock('1.1.0','1.0.1')}},/such as a dependency/],
    [{after:{'package-lock.json':lock('1.0.0')}},/version in package-lock\.json is not 1\.1\.0/],
    [{after:{'package.json':manifest('1.0.0')}},/1\.0\.0 is not higher than 1\.0\.0/],
    [{after:{'package.json':manifest('1.1.0-beta.1')}},/not of the form/],
    [{after:{'CHANGELOG.md':withEntry(NEW).replace('- One','- Other')}},/loses or changes an earlier line: - One/],
    [{after:{'CHANGELOG.md':OLD}},/must get one new entry, for 1\.1\.0\. New ones: none/],
    [{after:{'CHANGELOG.md':withEntry(NEW+'## v1.0.5\n\n')}},/must get one new entry/],
    [{after:{'CHANGELOG.md':OLD+'\n'+NEW}},/not the first one/],
    [{after:{'CHANGELOG.md':withEntry(NEW)+'- Never happened\n'}},/changes outside the new entry for 1\.1\.0/],
    [{after:{'CHANGELOG.md':withEntry(NEW).replace('- One','- Never happened\n- One')}},/changes outside/],
    [{after:{'CHANGELOG.md':withEntry(NEW).replace('Every release.','Every release.\n\nAnd more.')}},/changes outside/],
    [{title:'Release v1.2.0'},/title of the pull request/],[{title:'Release v1.1.0-beta.1 1.1.0'},/title/],[{title:'Release'},/title/]];
  for(const [change,error] of cases)assert.match(check(change).join('\n'),error);
});

test('a release that leaves the version or the changelog as it was fails',()=>{
  assert.match(check({changed:['CHANGELOG.md'],after:{'package.json':manifest('1.0.0'),'package-lock.json':lock('1.0.0')}}).join('\n'),/1\.0\.0 is not higher than 1\.0\.0/);
  assert.match(check({changed:['package.json','package-lock.json'],after:{'CHANGELOG.md':OLD}}).join('\n'),/CHANGELOG\.md must get one new entry/);
  assert.match(check({changed:['package.json','package-lock.json'],before:{'CHANGELOG.md':null},after:{'CHANGELOG.md':null}}).join('\n'),/CHANGELOG\.md must get one new entry/);
});

test('any other pull request leaves the version and the changelog alone',()=>{
  const files={'package.json':file(manifest('1.0.0')),'package-lock.json':file(lock('1.0.0')),'CHANGELOG.md':file(OLD)};
  const common=(after,before={})=>{const clean=side=>Object.fromEntries(Object.entries({...files,...side}).filter(([,item])=>item).map(([path,item])=>[path,typeof item==='string'?file(item):item]));return commonProblems({before:clean(before),after:clean({...before,...after})}).join('\n');};
  for(const [after,before] of [[{}],[{'package.json':manifest('1.0.0',{scripts:{}}),'package-lock.json':lock('1.0.0','2.0.0')}],[{'package-lock.json':null}],
    [{'package-lock.json':lock('1.0.0')},{'package-lock.json':lock('0.9.0')}],[{'package.json':manifest('1.0.0')},{'package.json':manifest(undefined)}],
    [{},{'package.json':null,'package-lock.json':null,'CHANGELOG.md':null}]])assert.equal(common(after,before),'');
  for(const [after,error,before] of [
    [{'package.json':manifest('1.1.0')},/^It changes the version in package\.json from 1\.0\.0 to 1\.1\.0\. Only a release/],
    [{'package.json':manifest('0.9.0')},/to 0\.9\.0/],[{'package.json':manifest(undefined)},/to none/],[{'package.json':null},/to none/],[{'package.json':'{'},/not valid JSON/],
    [{'package-lock.json':lock('1.1.0')},/^It changes the version of the project in package-lock\.json/],
    [{'package-lock.json':lock('1.0.0').replace('"name": "game",\n      "version": "1.0.0"','"name": "game",\n      "version": "1.1.0"')},/package-lock\.json/],
    [{'CHANGELOG.md':withEntry(NEW)},/^It changes CHANGELOG\.md\. Only a release/],[{'CHANGELOG.md':null},/deletes CHANGELOG/],[{'CHANGELOG.md':file(OLD,'100755')},/changes CHANGELOG/],
    [{'CHANGELOG.md':OLD},/adds CHANGELOG/,{'CHANGELOG.md':null}]])assert.match(common(after,before),error);
});

// The steps of the GitHub workflow, with real Git. Only gh is a stand-in.
test('the workflow takes the script from its own commit and compares the pull request with it',t=>{
  const root=mkdtempSync(join(tmpdir(),'release-guard-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const seed=join(root,'server','o','r.git'),bin=join(root,'bin'),folder=join(seed,'.github','workflows');
  mkdirSync(folder,{recursive:true});mkdirSync(bin);
  const env={...process.env,GIT_CONFIG_GLOBAL:join(root,'gitconfig'),GIT_CONFIG_NOSYSTEM:'1',HOME:root};
  const git=(...args)=>execFileSync('git',['-C',seed,'-c','user.name=t','-c','user.email=t@example.invalid',...args],{encoding:'utf8',env}).trim();
  const put=(files,message)=>{for(const [name,text] of Object.entries(files))writeFileSync(join(seed,name),text);git('add','.');git('commit','-qm',message);return git('rev-parse','HEAD');};
  git('init','-q','-b','main');git('config','uploadpack.allowFilter','true');
  copyFileSync(source('release-guard.mjs'),join(folder,'release-guard.mjs'));
  const start=put({'package.json':manifest('1.0.0'),'package-lock.json':lock('1.0.0'),'CHANGELOG.md':OLD,'a.txt':'1'},'start');
  git('switch','-qc','release/v1.1.0');
  const good=put({'package.json':manifest('1.1.0'),'package-lock.json':lock('1.1.0'),'CHANGELOG.md':withEntry(NEW)},'Release v1.1.0');
  // The copy of the pull request would always pass.
  const bad=put({'.github/workflows/release-guard.mjs':'process.exit(0)','a.txt':'2'},'More');
  git('switch','-q','main');const trusted=put({'a.txt':'3'},'Merged since');
  const yaml=readFileSync(source('release-guard.yml'),'utf8'),script=yaml.split('run: |\n')[1].replace(/^ {10}/gm,'');
  const title=join(root,'title');
  writeFileSync(join(bin,'gh'),'#!/bin/sh\n[ "$1" = api ] && [ "$2" = repos/o/r/pulls/7 ] && cat "'+title+'"\n');chmodSync(join(bin,'gh'),0o755);
  let turn=0;
  function run(head,name,release='true'){
    const temp=join(root,'run'+turn++);mkdirSync(temp);writeFileSync(title,name+'\n');git('update-ref','refs/pull/7/head',head);
    const {status,stdout,stderr}=spawnSync('bash',['-e','-c',script],{encoding:'utf8',env:{...env,PATH:bin+':'+process.env.PATH,GIT_ALLOW_PROTOCOL:'file',RUNNER_TEMP:temp,GITHUB_ACTIONS:'true',GITHUB_SERVER_URL:'file://'+join(root,'server'),GITHUB_REPOSITORY:'o/r',NUMBER:'7',BASE:'main',HEAD:head,GITHUB_WORKFLOW_SHA:trusted,RELEASE:release}});
    return {status,stdout,stderr};
  }
  assert.deepEqual(run(good,'Release v1.1.0'),{status:0,stdout:'Only the version and the changelog change.\n',stderr:''});
  const failed=run(bad,'Release v1.1.0');
  assert.equal(failed.status,1);assert.match(failed.stdout,/^::error title=Release check::It changes \.github\/workflows\/release-guard\.mjs[^\n]*\n::error[^\n]*It changes a\.txt/);
  assert.match(run(good,'Release v1.2.0 $(touch x)').stdout,/title of the pull request/);
  // The same commits from any other branch. A merge of the base branch brings nothing of its own.
  const released=run(good,'More','false');
  assert.equal(released.status,1);assert.match(released.stdout,/^::error[^\n]*It changes CHANGELOG\.md[^\n]*\n::error[^\n]*version in package\.json from 1\.0\.0 to 1\.1\.0/);
  git('switch','-qc','topic',start);put({'a.txt':'4'},'Work');const work=git('rev-parse','HEAD');
  assert.deepEqual(run(work,'Work','false'),{status:0,stdout:'The version and the changelog stay the same.\n',stderr:''});
  git('switch','-q','main');git('merge','-q','--no-ff','-m','Release',good);const after=git('rev-parse','HEAD');
  git('switch','-q','topic');git('merge','-q','-X','ours','-m','Update',after);
  assert.equal(run(git('rev-parse','HEAD'),'Work','false').status,0,'the release came with the base branch');
  assert.match(yaml,/\n  pull_request_target:\n/);assert.doesNotMatch(yaml,/^  pull_request:|^    if:/m);assert.match(yaml,/RELEASE: .*head\.repo\.full_name == github\.repository && startsWith\(github\.head_ref, 'release\/v'\)/);assert.match(yaml,/permissions:\n  contents: read\n  pull-requests: read\n/);assert.doesNotMatch(yaml,/uses:|secrets\./);
});
