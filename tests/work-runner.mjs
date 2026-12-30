// Runs the real host runner of the agent work. gh, Docker and the agent are local stand-ins.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {decide} from '../src/approvals.mjs';
import {gitTransport} from '../src/git-transport.mjs';
import {workflow} from '../src/workflow.mjs';

const exec=promisify(execFile);
const manifests={'package.json':'{"name":"x","version":"1.0.0"}','package-lock.json':'{"name":"x","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"x","version":"1.0.0"}}}'};
const identity=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false'];
// agent: the shell script that stands in for the agent. files: more files of the base branch.
// provider: who works. program: the folder of BranchValet, when it is a copy.
// npm: whether the base branch has package.json. issue: what GitHub answers about it. env: more variables of the runner.
export async function setup(t,{pr=false,agent,files={},issue,env:more={},npm=true,provider='claude',program=fileURLToPath(new URL('..',import.meta.url))}={}){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'base-moved-'))),dir=join(root,'work'),remote=join(root,'remote.git'),main=join(root,'main'),bin=join(root,'bin'),state=join(root,'state');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const at=folder=>async(...args)=>(await exec('git',['-C',folder,...identity,...args])).stdout.trim();
  for(const folder of [main,dir,bin])mkdirSync(folder);
  const branch=pr?'topic':'agent/issue-7',git=at(dir),host=at(main);
  await host('init','-q','-b','master');
  const commit=async files=>{for(const [name,text] of Object.entries(files)){mkdirSync(dirname(join(main,name)),{recursive:true});writeFileSync(join(main,name),text);}await host('add','.');await host('commit','-qm','master '+Object.keys(files));return host('rev-parse','HEAD');};
  const base=await commit({...(npm?manifests:{}),'a.txt':'one\n','.gitignore':'node_modules\n',...files});
  await exec('git',['clone','-q','--bare',main,remote]);await host('remote','add','origin',remote);
  // A merge of another PR into master.
  const move=async files=>{const sha=await commit(files);await host('push','-q','origin','master');return sha;};
  let head='';
  if(pr){await host('switch','-qc',branch);head=await commit({'first.txt':'1\n'});await host('push','-q','origin',branch);await host('switch','-q','master');}
  await git('init','-q','-b','master');await git('remote','add','origin','https://github.com/o/r.git');
  const tip=`$(git -C '${remote}' rev-parse master)`;
  writeFileSync(join(bin,'gh'),`#!/bin/sh
case "$*" in
  "repo view "*) echo '{"defaultBranchRef":{"name":"master"}}';;
  "api repos/o/r/commits/master") echo "{\\"sha\\":\\"${tip}\\"}";;
  *"--json body,labels") echo '{"body":"","labels":[]}';;
  "pr view "*) echo "{\\"state\\":\\"OPEN\\",\\"headRefName\\":\\"${branch}\\",\\"headRefOid\\":\\"${head}\\",\\"baseRefOid\\":\\"${tip}\\",\\"baseRefName\\":\\"master\\",\\"isCrossRepository\\":false,\\"isDraft\\":false,\\"closingIssuesReferences\\":[]}";;
  "api repos/o/r/issues/"*) cat '${root}/issue.json';;
  "issue view "*) echo '{"title":"The title"}';;
  "pr list "*|"api --paginate "*) echo '[]';;
  "pr create "*|"pr comment "*) printf '%s' "$*" > '${root}/comment';;
  "issue edit "*|"api -X DELETE "*) ;;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac
`);
  const scanner=fileURLToPath(new URL('./fake-scanner.mjs',import.meta.url));
  writeFileSync(join(bin,'docker'),`#!/bin/sh
export ROOT='${root}' ID='${identity.join(' ')}'
case "$1 $*" in
  "info "*) echo 17179869184; exit;;
  "stats "*|"volume "*|"stop "*|"rm "*) exit;;
  "run "*"tar -czf -"*) mkdir -p '${root}/deps/node_modules'; cd '${root}/deps'; echo installed >> '${root}/installs.log'; '${process.execPath}' -e 'JSON.parse(fs.readFileSync(0)).forEach((text,i)=>fs.writeFileSync(["package.json","package-lock.json"][i],text))'; tar -czf - package.json package-lock.json node_modules; exit;;
  "run "*"npm install --package-lock-only"*) if [ -e '${root}/npm-error' ]; then cat '${root}/npm-error' >&2; rm '${root}/npm-error'; exit 1; fi; exec '${process.execPath}' -e 'const [pkg,lock]=JSON.parse(fs.readFileSync(0)).map(JSON.parse);lock.packages[""].dependencies=pkg.dependencies;for(const [name,version] of Object.entries(pkg.dependencies))lock.packages["node_modules/"+name]={version,resolved:"https://registry.npmjs.org/"+name,integrity:"sha512-x"};console.log(JSON.stringify(lock))';;
  "run "*"scan source"*) '${process.execPath}' -e 'const lock=JSON.parse(fs.readFileSync(/src=([^,]+),dst=.input/.exec(process.argv.slice(1).join(" "))[1]));fs.writeFileSync("${root}/scanned.json",JSON.stringify(Object.keys(lock.packages)));console.log(JSON.stringify({results:[{packages:Object.entries(lock.packages).filter(([path])=>path).map(([path,item])=>{const name=path.split("node_modules/").at(-1),bad=fs.existsSync("${root}/vulnerable.json")?JSON.parse(fs.readFileSync("${root}/vulnerable.json"))[name+"@"+item.version]:null;return {package:{name,version:item.version,ecosystem:"npm"},...(bad?{groups:[{ids:[bad.id],max_severity:"8.1"}],vulnerabilities:[{id:bad.id,summary:"Demo problem",affected:[{package:{ecosystem:"npm",name},ranges:[{events:[{fixed:bad.fixed}]}]}]}]}:{})};})}]}))' -- "$@"; echo 'Loaded npm local db' >&2; exit;;
  "run "*"--network none --name pr-tests-"*) cat > '${root}/tested.tgz'; echo tested >> '${root}/tests.log'; if [ -e '${root}/during-tests.sh' ]; then . '${root}/during-tests.sh'; fi; exit;;
  "run "*pr-tests-*) cat > /dev/null; exit;;
  "run "*) echo scan >> '${root}/scans.log'; exec '${process.execPath}' '${scanner}' "$@";;
  "exec "*) shift;;
  *) echo "no docker $*" >&2; exit 9;;
esac
while :; do case "$1" in -w) shift 2;; -e|--env) case "$2" in *=*) export "$2";; esac; shift 2;; -i) shift;; *) break;; esac; done
shift
cd '${dir}'
unset GIT_DIR TMPDIR
[ "$4" != open ] || set -- "$1" "$2" "$3" open '${dir}' "$6"
if [ "$1" = /usr/local/bin/agent-entrypoint ]; then printf '%s\\n=====\\n' "$5" >> '${root}/agent.log'; . '${root}/agent.sh'; exit 0; fi
case "$*" in *.git/hooks*) exit 0;; esac
exec "$@"
`);
  writeFileSync(join(root,'agent.sh'),agent);if(issue)writeFileSync(join(root,'issue.json'),JSON.stringify(issue));
  for(const name of ['gh','docker'])chmodSync(join(bin,name),0o755);
  const file=join(program,'src/implementation.mjs');
  const env={...process.env,
    PATH:bin+':'+process.env.PATH,DISPATCH_STATE_DIR:state,DISPATCH_MANUAL:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+remote+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/o/r.git',...more};
  // A database of known problems that is up to date, so nothing is downloaded.
  const osv=join(state,'osv'),revision='0'.repeat(64);mkdirSync(osv,{recursive:true});writeFileSync(join(osv,revision+'.zip'),'x');writeFileSync(join(osv,'npm.json'),JSON.stringify({revision,size:1,updated:Date.now()}));
  env.DISPATCH_OSV_DIR=osv;
  const run=()=>exec(process.execPath,[file,'box','image','key',pr?'pr-work':'work',provider,'o/r','7','Do it',...(pr?[branch,head]:[])],{timeout:60000,env});
  const discussion=()=>gitTransport({repo:'o/r',container:'box',dir:'/workspace/key/issue-7-work',root:state,run:(command,args,options)=>exec(command,args,{...options,env})}).checkout({kind:'discuss',number:7});
  const store=workflow('o/r',7,pr,state),read=name=>existsSync(join(root,name))?readFileSync(join(root,name),'utf8'):'';
  return {root,dir,env,git,remote,base,move,run,discussion,store,read,branch,
    prompts:()=>read('agent.log').split('\n=====\n').slice(0,-1),names:()=>store.read().events.map(event=>event.name),
    published:async()=>(await exec('git',['-C',remote,'rev-parse','-q','--verify','refs/heads/'+branch]).catch(()=>({stdout:''}))).stdout.trim(),
    // The work is done and waits for the review of its script.
    async waiting(){
      await assert.rejects(run(),/Security review required/);
      const {pending}=store.read();
      assert.match(pending.items.join(),/run\.sh/);
      return pending;
    },
    accept(){const {pending}=store.read();decide(store,pending.id,new Set(pending.items.keys()),'');}};
}
