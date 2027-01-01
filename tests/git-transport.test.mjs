import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {findingReader,gitTransport,ciChanges,textPrivacy} from '../src/git-transport.mjs';
import {LIMIT} from '../src/push-size.mjs';
import {maskDiff,valueHash} from '../src/privacy.mjs';
import {scanSecrets} from '../src/secret-scanner.mjs';
import {issueContext} from '../src/issue-context.mjs';

const exec=promisify(execFile),scanner=fileURLToPath(new URL('./fake-scanner.mjs',import.meta.url));
// Real Git on both sides. docker is a stand-in that drops the token from the
// environment, as docker exec does, and records what it was asked to run.
async function setup(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'transport-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const remote=join(root,'remote.git'),seed=join(root,'seed'),bin=join(root,'bin'),log=join(root,'docker.log'),dir=join(root,'workspace','issue-7-work');
  mkdirSync(seed);mkdirSync(bin);
  const git=async(cwd,...args)=>(await exec('git',['-C',cwd,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args])).stdout.trim();
  const commit=async(cwd,files,message)=>{
    for(const [name,text] of Object.entries(files)){mkdirSync(join(cwd,name,'..'),{recursive:true});writeFileSync(join(cwd,name),text);}
    await git(cwd,'add','.');await git(cwd,'commit','-qm',message);return git(cwd,'rev-parse','HEAD');
  };
  await git(seed,'init','-q','-b','main');
  const base=await commit(seed,{'a.txt':'one\n'},'base');
  await git(seed,'switch','-qc','topic');
  const head=await commit(seed,{'a.txt':'two\n'},'topic');
  await git(seed,'switch','-q','main');
  await git(seed,'clone','-q','--bare',seed,remote);
  await git(remote,'update-ref','refs/pull/9/head',head);
  writeFileSync(join(bin,'docker'),`#!/bin/sh
echo "$*" >> '${log}'
[ "$1" != run ] || exec '${process.execPath}' '${scanner}' "$@"
shift
while :; do case "$1" in -i) shift;; -e) export "$2"; shift 2;; -w) cd "$2"; shift 2;; *) break;; esac; done
shift
unset GIT_DIR
exec env -u GH_TOKEN "$@"
`);
  chmodSync(join(bin,'docker'),0o755);
  const run=(file,args,options={})=>exec(file,args,{...options,env:{...(options.env||process.env),PATH:bin+':'+process.env.PATH,GH_TOKEN:'secretvalue',
    GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git'}});
  const scan=(files,options)=>scanSecrets(files,{...options,run,schedule:(kind,opts,work)=>work({container:'scan'})});
  const at=folder=>gitTransport({repo:'o/r',container:'box',dir:folder,run,scan,root:join(root,'state')});
  const texts=(options={})=>textPrivacy({repo:'o/r',run,scan,root:join(root,'state'),...options});
  return {root,remote,seed,dir,texts,run,scan,git,commit,base,head,at,transport:at(dir),log:()=>readFileSync(log,'utf8')};
}

test('issue work is prepared, collected and pushed without a token in the container',async t=>{
  const {remote,dir,git,commit,base,transport,log}=await setup(t);
  await transport.checkout({kind:'work',number:7});
  assert.equal(await git(dir,'branch','--show-current'),'agent/issue-7');
  assert.equal(await git(dir,'rev-parse','HEAD'),base);
  assert.equal(await git(dir,'symbolic-ref','--short','refs/remotes/origin/HEAD'),'origin/main');
  const sha=await commit(dir,{'b.txt':'new\n'},'work');
  await transport.checkout({kind:'work',number:7});
  assert.equal(await git(dir,'rev-parse','HEAD'),sha);
  await transport.push({sha,branch:'agent/issue-7',base});
  assert.equal(await git(remote,'rev-parse','agent/issue-7'),sha);
  assert.doesNotMatch(log(),/secretvalue|GH_TOKEN/);
  assert.doesNotMatch(readFileSync(join(dir,'.git/config'),'utf8'),/secretvalue|credential/);
});

test('PR work follows the branch and refuses moved heads, lost work and the default branch',async t=>{
  const {root,remote,seed,git,commit,base,head,at}=await setup(t);
  const dir=join(root,'workspace','issue-9-work'),transport=at(dir),work={kind:'pr-work',number:9,branch:'topic',expected:head};
  await transport.checkout(work);
  assert.equal(await git(dir,'rev-parse','HEAD'),head);
  await assert.rejects(transport.checkout({...work,branch:'main',expected:base}),/Refusing default branch/);
  writeFileSync(join(dir,'a.txt'),'unsaved\n');
  await assert.rejects(transport.checkout(work),/unsaved changes/);
  await transport.checkout({...work,edit:true});
  assert.equal(readFileSync(join(dir,'a.txt'),'utf8'),'unsaved\n');
  await git(dir,'checkout','a.txt');
  await git(seed,'switch','-q','topic');
  const next=await commit(seed,{'c.txt':'c\n'},'someone else');
  await git(seed,'push','-q',remote,'topic');
  await assert.rejects(transport.checkout(work),/PR branch moved/);
  // A push never overwrites commits it does not contain.
  const mine=await commit(dir,{'d.txt':'d\n'},'mine');
  await assert.rejects(transport.push({sha:mine,branch:'topic',base,expected:head}));
  assert.equal(await git(remote,'rev-parse','topic'),next);
});

test('a review checks out the PR head and discards what an earlier review left',async t=>{
  const {root,remote,seed,git,commit,head,at}=await setup(t);
  const dir=join(root,'workspace','issue-7-review'),transport=at(dir);
  await transport.checkout({kind:'review',number:9});
  assert.equal(await git(dir,'rev-parse','HEAD'),head);
  assert.equal(await git(dir,'diff','--name-only','origin/main...HEAD'),'a.txt');
  writeFileSync(join(dir,'a.txt'),'scribble\n');
  await git(seed,'switch','-q','topic');
  const next=await commit(seed,{'c.txt':'c\n'},'more');
  await git(seed,'push','-q',remote,'topic:refs/pull/9/head');
  await transport.checkout({kind:'review',number:9});
  assert.equal(await git(dir,'rev-parse','HEAD'),next);
  assert.equal(await git(dir,'status','--porcelain'),'');
});

test('a read checkout is always a clean copy of the default branch',async t=>{
  const {root,remote,seed,git,commit,at}=await setup(t);
  const dir=join(root,'workspace','analysis'),transport=at(dir);
  await transport.checkout({kind:'read',number:0});
  writeFileSync(join(dir,'a.txt'),'scribble\n');writeFileSync(join(dir,'left.txt'),'x');
  const next=await commit(seed,{'c.txt':'c\n'},'newer');
  await git(seed,'push','-q',remote,'main');
  await transport.checkout({kind:'read',number:0});
  assert.equal(await git(dir,'rev-parse','HEAD'),next);
  assert.equal(await git(dir,'status','--porcelain'),'');
});

test('CI files need an approval of their exact content before a push',async t=>{
  const {remote,dir,git,commit,base,transport}=await setup(t);
  await transport.checkout({kind:'work',number:7});
  const file='.github/workflows/ci.yml',push={branch:'agent/issue-7',base};
  const sha=await commit(dir,{[file]:'on: push\n'},'ci');
  await assert.rejects(transport.push({...push,sha}),/CI files changed without your approval: \.github\/workflows\/ci\.yml/);
  await assert.rejects(git(remote,'rev-parse','--verify','-q','agent/issue-7'));
  const raw=await git(dir,'diff','--raw','--no-abbrev','--no-renames','-z',base,sha);
  const {files,key}=ciChanges(raw);
  assert.deepEqual(files,[file]);
  const other=await commit(dir,{[file]:'on: pull_request_target\n'},'different');
  await assert.rejects(transport.push({...push,sha:other,approved:key}),/without your approval/);
  await transport.push({...push,sha,approved:key});
  assert.equal(await git(remote,'rev-parse','agent/issue-7'),sha);
});

test('CI files already in the PR or merged from the base are not asked about again',()=>{
  const row=(name,id)=>':100644 100644 0 '+id+' M\0'+name+'\0';
  assert.deepEqual(ciChanges(row('ci.yml','1'),'').files,[]);
  assert.deepEqual(ciChanges('',row('ci.yml','1')),{files:[],key:''});
  assert.deepEqual(ciChanges(row('ci.yml','1'),row('ci.yml','1')).files,['ci.yml']);
});

test('agents without GitHub access get the issue and PR context, newest comments first to stay',async()=>{
  const comments=Array.from({length:20},(_,i)=>({author_association:'OWNER',user:{login:'u'},created_at:'d'+i,body:i+' '+'x'.repeat(3000)}));
  const run=async args=>JSON.stringify(/issues\/7\/comments/.test(args.at(-1))?[comments]:args[0]==='pr'?
    {number:9,title:'T',body:'B',baseRefName:'main'}:!/pulls\/9\/comments/.test(args.at(-1))?[[]]:[[{author_association:'COLLABORATOR',user:{login:'r'},path:'a.txt',line:3,body:'here'}]]);
  const {base,text}=await issueContext('o/r',7,9,run),data=JSON.parse(text.split('\n')[2]);
  assert.equal(base,'main');
  assert.equal(data.issueComments.entries.at(-1).at,'d19');
  assert.equal(data.issueComments.omittedOlder+data.issueComments.entries.length,20);
  assert.equal(data.pullRequest.inlineComments[0].path,'a.txt');
  assert.ok(text.length<60000);
  assert.equal((await issueContext('o/r',7,undefined,run)).base,undefined);
});

const token='ghp_'+'k3Y9'.repeat(9),address=['ana','acme-corp.io'].join('@');
async function gate(t){
  const root=mkdtempSync(join(tmpdir(),'transport-key-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  process.env.DISPATCH_STATE_DIR=root;
  const context=await setup(t);
  await context.transport.checkout({kind:'work',number:7});
  const {dir,git}=context;
  return {...context,remove:async name=>{await git(dir,'rm','-q',name);await git(dir,'commit','-qm','remove');return git(dir,'rev-parse','HEAD');}};
}
const where=({findings})=>findings.map(item=>[item.type,item.path]);

test('a key added in one commit and deleted in the next still stops the push',async t=>{
  const {remote,dir,git,commit,remove,base,transport,log}=await gate(t);
  await commit(dir,{'config.js':'const t="'+token+'";\n'},'add');
  const sha=await remove('config.js'),push={sha,branch:'agent/issue-7',base};
  assert.equal(await git(dir,'diff',base,sha),'');
  const result=await transport.privacy({sha,base});
  assert.deepEqual(where(result),[['credential','config.js']]);
  await assert.rejects(transport.push(push),error=>/Private data without your approval: Credential .*config\.js:1/.test(error.message)&&!error.message.includes(token));
  await assert.rejects(git(remote,'rev-parse','--verify','-q','agent/issue-7'));
  await assert.rejects(transport.push({...push,cleared:['other']}),/without your approval/);
  await transport.push({...push,cleared:result.findings.map(item=>item.key)});
  assert.equal(await git(remote,'rev-parse','agent/issue-7'),sha);
  assert.ok(!log().includes(token));
  // What GitHub already has is not asked about again.
  await transport.checkout({kind:'work',number:7});
  const next=await commit(dir,{'b.txt':'b\n'},'next');
  assert.deepEqual((await transport.privacy({sha:next,base})).findings,[]);
});
test('Git attributes, a merge or a commit message cannot hide private data',async t=>{
  const {dir,git,commit,base,transport}=await gate(t);
  await commit(dir,{'.gitattributes':'* -diff -text\n*.txt binary\n','x.txt':token},'hidden');
  await git(dir,'switch','-qc','side',base);await commit(dir,{'side.txt':'side\n'},'side');
  await git(dir,'switch','-q','agent/issue-7');await git(dir,'merge','-q','--no-commit','--no-ff','side');
  const sha=await commit(dir,{'merged.txt':address+'\n'},'merge\n\nReported by +'+'54 9 11 2345'+'-6789');
  assert.deepEqual(where(await transport.privacy({sha,base})),[['credential','x.txt'],['email','merged.txt'],['phone','Commit message']]);
});
test('an unpublished commit shows the private address of its author, texts are checked too',async t=>{
  const {dir,git,base,transport}=await gate(t);
  await git(dir,'-c','user.email='+address,'commit','-q','--allow-empty','-m','mine');
  const sha=await git(dir,'rev-parse','HEAD'),texts=[{place:'PR summary',text:'Uses '+token}];
  assert.deepEqual(where(await transport.privacy({sha,base,texts})),[['credential','PR summary'],['email','Commit author']]);
  await assert.rejects(transport.push({sha,base,branch:'agent/issue-7',texts,cleared:(await transport.privacy({sha,base})).findings.map(item=>item.key)}),/PR summary/);
});
test('the policy counts from the base branch only, and published personal data does not ask',async t=>{
  const {remote,seed,dir,git,commit,transport,base}=await gate(t),policy='.branch-valet/privacy.json';
  const rules=JSON.stringify({allow:[{path:'AUTHORS',type:'email',reason:'Credits'}]});
  let sha=await commit(dir,{AUTHORS:address+'\n',[policy]:rules},'loosen its own check');
  assert.deepEqual(where(await transport.privacy({sha,base})),[['policy',policy],['email','AUTHORS']]);
  await git(seed,'switch','-q','main');
  const merged=await commit(seed,{[policy]:rules,'CONTACT':'x@'+'acme-corp.io\n'},'policy');
  await git(seed,'push','-q',remote,'main');
  await git(dir,'reset','-q','--hard',base);
  await transport.checkout({kind:'work',number:7});
  await git(dir,'merge','-q',merged);
  sha=await commit(dir,{AUTHORS:address+'\n',README:address+'\nx@'+'acme-corp.io\n'},'work');
  assert.deepEqual(where(await transport.privacy({sha,base:merged})),[['email','README']]);
});

test('text for GitHub is checked against the base branch, its policy and its history',async t=>{
  const {seed,remote,git,commit,texts,log}=await setup(t),token='ghp_'+'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF3hJ5';
  const publish=()=>git(seed,'push','-q',remote,'main');
  await commit(seed,{'team.txt':'lead@corp.org\n','.branch-valet/privacy.json':JSON.stringify({allow:[
    {path:'github:issues',type:'phone',reason:'support line'},{path:'**',type:'email',reason:'files only'}]})},'policy');
  await publish();
  const at=(text,options={})=>texts()({texts:[{place:'Issue text',scope:'github:issues',text}],...options});
  assert.deepEqual((await at('Nothing here, ask lead@corp.org or +54 11 4321 8765')).items,[],'published and allowed data does not ask');
  const {items,remove}=await at('Token '+token+'\nmail ana@corp.org');
  assert.deepEqual(items.map(item=>[item.type,item.path,item.line,item.allowable]),[['credential','Issue text',1,false],['email','Issue text',2,true]]);
  assert.doesNotMatch(JSON.stringify(items),new RegExp(token+'|ana@corp'));
  assert.equal(remove('a '+token+' b ana@corp.org',[items[0].key]),'a [removed] b ana@corp.org');
  assert.deepEqual((await at('Token '+token+'\nmail ana@corp.org',{cleared:items.map(item=>item.key)})).items,[]);
  // The policy names issues, not reviews. A value that is only in the PR is public too.
  await git(seed,'switch','-q','topic');
  await git(remote,'fetch','-q',seed,'+topic:refs/pull/9/head');
  const review=text=>texts()({branch:'main',pull:9,texts:[{place:'Review',scope:'github:reviews',text}]});
  assert.deepEqual((await review('Call +54 11 4321 8765')).items.map(item=>item.type),['phone']);
  await commit(seed,{'c.txt':'eva@corp.org\n'},'contact');
  await git(remote,'fetch','-q',seed,'+topic:refs/pull/9/head');
  assert.deepEqual((await review('Remove eva@corp.org')).items,[]);
  assert.deepEqual((await at('Remove eva@corp.org')).items.map(item=>item.type),['email']);
  assert.doesNotMatch(log(),new RegExp(token));
});

test('text for a repository without commits is still checked, and a failed read stops it',async t=>{
  const {root,remote,texts}=await setup(t);
  rmSync(remote,{recursive:true});
  const text={texts:[{place:'Issue text',scope:'github:issues',text:'ana@corp.org'}]};
  await assert.rejects(texts()(text));
  await exec('git',['init','-q','--bare',remote]);
  assert.equal((await texts({root:join(root,'other')})(text)).items.length,1);
});

test('a finding is read on the host from its own commit, masked, whatever the checkout says',async t=>{
  const {root,dir,git,commit,base,transport}=await setup(t);
  const run=(file,args,options)=>file==='git'?exec(file,args,options):assert.fail('The container is not needed');
  const reader=findingReader({repo:'o/r',run,root:join(root,'state')});
  await transport.checkout({kind:'work',number:7});
  const token='password = "Zx9-kk2-Qw81"',mail='ana.lopez@acme-corp.dev';
  const added=await commit(dir,{'team.txt':'intro\nowner '+mail+'\n'+token+'\nend\n','.env':'API=abcdef12345\n','pic.png':'not really'},'add');
  const sha=await commit(dir,{'team.txt':'intro\n'},'remove');
  // The agent can make its own Git show another commit.
  await git(dir,'replace',added,base);
  const {findings}=await transport.privacy({sha,base});
  const find=(type,path='team.txt')=>findings.find(item=>item.type===type&&item.path===path);
  const state={pending:{sha,base,items:findings.filter(item=>!['credential','private-key'].includes(item.type)),secrets:findings.filter(item=>item.type==='credential').map(item=>item.hash)}};
  const shown=await reader.diff(find('email'),state);
  assert.match(shown,/\+owner \[masked\]/);assert.match(shown,/\+end/);
  assert.doesNotMatch(shown,/ana\.lopez|Zx9/);
  const open=await reader.diff(find('email'),state,{reveal:true});
  assert.match(open,/\+owner ana\.lopez@acme-corp\.dev/);assert.doesNotMatch(open,/Zx9/);
  await assert.rejects(reader.diff(find('credential','.env'),{pending:{...state.pending,items:findings}}),/contents are not shown/);
  await assert.rejects(reader.diff({...find('email'),path:'.env'},state),/contents are not shown/);
  assert.equal(String(await reader.image(find('image','pic.png'))),'not really');
  await assert.rejects(reader.diff({...find('email'),commit:'a'.repeat(40)},state),/no longer on this computer/);
});
test('a value that no rule finds again hides its whole line',()=>{
  const diff='@@ -1 +1,3 @@\n same\n+odd value here\n+plain';
  assert.equal(maskDiff(diff,{text:'same\nodd value here\nplain',places:[{line:2,context:'odd •••'}]}),'@@ -1 +1,3 @@\n same\n+odd •••\n+plain');
});
test('a name is masked wherever the diff has it',()=>{
  const text='by Ana Lopez\nAna  Lopez wrote it';
  assert.doesNotMatch(maskDiff('@@ -0,0 +1,2 @@\n+'+text.replaceAll('\n','\n+'),{text,people:['Ana Lopez'],hidden:[valueHash('Ana Lopez')]}),/Lopez/);
});

test('a push is measured with every commit, and one over the limit never leaves the computer',async t=>{
  const {remote,dir,git,commit,base,transport}=await setup(t);
  await transport.checkout({kind:'work',number:7});
  const small=await commit(dir,{'b.txt':'new\n'},'small');
  assert.ok((await transport.privacy({sha:small,base})).size.bytes<2000);
  await commit(dir,{'docs/view 1.bin':randomBytes(1500000)},'heavy');
  await git(dir,'rm','-q','docs/view 1.bin');
  const deleted=await commit(dir,{'b.txt':'newer\n'},'without it');
  const {size}=await transport.privacy({sha:deleted,base});
  assert.ok(size.bytes>1500000&&size.bytes<1520000);
  assert.deepEqual(size.files[0],{path:'docs/view 1.bin',bytes:1500000});
  for(let part=0;part<3;part++)await commit(dir,{['art/part'+part+'.glb']:randomBytes(17000000)},'model '+part);
  const sha=await git(dir,'rev-parse','HEAD');
  assert.ok(LIMIT<52500000);
  for(const check of ['privacy','push'])
    await assert.rejects(transport[check]({sha,base,branch:'agent/issue-7'}),/^Error: Push too large: 52\.\d MB, and the limit is 50 MB\. Largest new files: art\/part\d\.glb 17\.0 MB.*Nothing was sent to GitHub\.$/);
  await assert.rejects(git(remote,'rev-parse','--verify','-q','agent/issue-7'));
});

test('an HTTP error of GitHub is shown with the size of the push',async t=>{
  const {root,dir,commit,base,transport,run,scan}=await setup(t);
  await transport.checkout({kind:'work',number:7});
  const sha=await commit(dir,{'b.txt':'new\n'},'work');
  const server=createServer((request,response)=>{response.statusCode=400;response.end();});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));t.after(()=>server.close());
  const web=(file,args,options={})=>run(file,args,{...options,env:{...(options.env||process.env),no_proxy:'127.0.0.1',NO_PROXY:'127.0.0.1'}});
  // Only the push goes to the server: everything else reads the local copy.
  const to='http://127.0.0.1:'+server.address().port+'/r.git';
  const pushing=(file,args,options)=>web(file,args.includes('push')?args.map(arg=>arg==='https://github.com/o/r.git'?to:arg):args,options);
  const other=gitTransport({repo:'o/r',container:'box',dir,run:pushing,scan,root:join(root,'state')});
  await assert.rejects(other.push({sha,branch:'agent/issue-7',base}),error=>{
    assert.match(error.message,/^GitHub refused the upload \(HTTP 400\)\. The push was 0\.0 MB, within the limit of 50 MB\.\n.*400/s);
    assert.match(error.cause.cmd,/^git /);
    return true;
  });
});

test('deleting the settings of BranchValet stops too, and the deletion can be read',async t=>{
  const {root,dir,commit,remove,base,transport}=await gate(t),name='.branch-valet/config.json';
  await commit(dir,{[name]:'{"agents":{"review":1}}\n'},'settings');
  const sha=await remove(name),{findings}=await transport.privacy({sha,base});
  assert.deepEqual(where({findings}),[['policy',name],['policy',name]]);
  const gone=findings.find(item=>/^Deletes/.test(item.title)),reader=findingReader({repo:'o/r',run:exec,root:join(root,'state')});
  assert.match(await reader.diff(gone,{pending:{sha,base,items:findings}}),/-\{"agents"/);
});
