// All Git traffic with GitHub happens here, on the host. A private bare
// repository fetches and pushes with your gh sign-in. It exchanges objects with
// the agent's checkout through docker exec, so no GitHub credential ever enters
// a container. The bare repository has no checkout, so nothing the agent writes
// (hooks, config, attributes) runs on the host.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const hash=text=>createHash('sha256').update(text).digest('hex');
const SHA=/^[a-f0-9]{40}$/;
// Files that run in CI with repository access.
export const ciPaths=['.github/workflows','.github/actions'];
export const ciDiff=(from,to)=>['diff','--raw','--no-abbrev','--no-renames','--no-ext-diff','-z',from,to,'--',...ciPaths];

// The CI files a push would introduce: those that differ from the base branch
// and from what the PR already has on GitHub. key identifies their exact content.
export function ciChanges(fromBase,fromHead){
  const parse=raw=>{
    const parts=String(raw).split('\0'),files=new Map();
    for(let i=0;i+1<parts.length;i+=2)files.set(parts[i+1],parts[i]);
    return files;
  };
  const base=parse(fromBase),head=fromHead===undefined?base:parse(fromHead);
  const files=[...base.keys()].filter(file=>head.has(file)).sort();
  return {files,key:files.length?hash(JSON.stringify(files.map(file=>[file,base.get(file)]))):''};
}

const prepareScript=`
kind=$1 number=$2 branch=$3 expected=$4 default=$5 edit=$6
fail(){ echo "$1" >&2; exit 1; }
# Brings the current branch up to a commit from GitHub. When both sides have new
# commits it reports them and changes nothing. Unsaved work becomes a commit first.
align(){
  git merge-base --is-ancestor "$1" HEAD && return
  if [ -n "$(git status --porcelain)" ] && [ "$kind" != discuss ] && ! git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    git add -A -- . ':(exclude)node_modules'
    git diff --cached --quiet || git commit -q --no-verify -m "Unsaved work kept by the dispatcher"
  fi
  if git merge-base --is-ancestor HEAD "$1" && git merge -q --ff-only "$1" 2>/dev/null; then return; fi
  echo "DIVERGED $(git rev-parse HEAD) $1"
}
git symbolic-ref refs/remotes/origin/HEAD "refs/remotes/origin/$default"
git config user.name "Issue Dispatcher"
git config user.email "issue-dispatcher@users.noreply.github.com"
if [ "$kind" = pr-work ]; then
  git check-ref-format "refs/heads/$branch"
  [ "$branch" != "$default" ] || fail "Refusing default branch"
  [ "$(git rev-parse "refs/remotes/origin/$branch")" = "$expected" ] || fail "PR branch moved"
  if [ -n "$(git status --porcelain)" ]; then
    # Resume in place only. The ancestry check below still applies.
    [ "$edit" = yes ] && [ "$(git branch --show-current)" = "$branch" ] || fail "PR workspace has unsaved changes"
  elif git show-ref --verify --quiet "refs/heads/$branch"; then
    git switch -q -- "$branch"
  else
    git switch -q --no-track -c "$branch" "$expected"
  fi
  align "$expected"
elif [ "$kind" = read ]; then
  # Disposable copy of the default branch. Nothing in it is kept.
  git checkout -q --force --detach "refs/remotes/origin/$default"
  git clean -qfd
elif [ "$kind" = review ]; then
  [ -z "$expected" ] || [ "$(git rev-parse "refs/remotes/origin/pr-$number")" = "$expected" ] || fail "The PR has new commits. Start the review again."
  if git show-ref --verify --quiet "refs/heads/review/pr-$number"; then git switch -q "review/pr-$number"
  else git switch -q --no-track -c "review/pr-$number" "refs/remotes/origin/pr-$number"; fi
  git reset -q --hard "refs/remotes/origin/pr-$number"
elif git show-ref --verify --quiet "refs/heads/$branch"; then
  git switch -q "$branch"
  if git show-ref --verify --quiet "refs/remotes/origin/$branch"; then align "$(git rev-parse "refs/remotes/origin/$branch")"; fi
elif git show-ref --verify --quiet "refs/remotes/origin/$branch"; then git switch -q --no-track -c "$branch" "refs/remotes/origin/$branch"
else git switch -q --no-track -c "$branch" "refs/remotes/origin/$default"; fi
`;

export function gitTransport({repo,container,dir,run=exec,root=process.env.DISPATCH_STATE_DIR||join(homedir(),'.issue-dispatcher')}){
  if(!/^[-\w.]+\/[-\w.]+$/.test(repo)||!/^[-\w.]+$/.test(container)||!/^\/[-\w./]+$/.test(dir))throw Error('Invalid checkout.');
  const url='https://github.com/'+repo+'.git',bare=join(root,'git',hash(repo)+'.git');
  // Each checkout has its own refs, so parallel tasks never contend for them.
  const space='refs/dispatch/'+hash(container+dir).slice(0,16)+'/';
  const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'};
  const host=async(...args)=>(await run('git',['--git-dir='+bare,'-c','core.hooksPath=/dev/null',
    '-c','credential.helper=','-c','credential.helper=!gh auth git-credential',...args],{timeout:300000,maxBuffer:32<<20,env})).stdout;
  const inside=(args,options=[])=>run('docker',['exec',...options,'-e','GIT_CONFIG_COUNT=1','-e','GIT_CONFIG_KEY_0=core.hooksPath','-e','GIT_CONFIG_VALUE_0=/dev/null',
    container,...args],{timeout:180000,maxBuffer:8<<20});
  const peer='ext::docker exec -i -w '+dir+' '+container+' git -c core.hooksPath=/dev/null -c receive.autogc=false -c uploadpack.allowAnySHA1InWant=true ';
  const open=()=>run('git',['init','-q','--bare',bare],{timeout:30000,env});

  // Copies every branch, and the PR head for a review, from GitHub to the checkout.
  async function sync(pr){
    await open();
    await host('fetch','-q','--no-tags','--prune','--no-write-fetch-head',url,'+refs/heads/*:'+space+'heads/*',
      ...(pr?['+refs/pull/'+Number(pr)+'/head:'+space+'pull/'+Number(pr)]:[]));
    await inside(['sh','-ec','mkdir -p "$1"; cd "$1"; [ -d .git ] || git init -q; git remote get-url origin >/dev/null 2>&1 || git remote add origin "$2"','open',dir,url]);
    await host('-c','protocol.ext.allow=always','push','-q','--force',peer+'receive-pack .',space+'heads/*:refs/remotes/origin/*',
      ...(pr?[space+'pull/'+Number(pr)+':refs/remotes/origin/pr-'+Number(pr)]:[]));
  }
  // kind: read (disposable default branch), work or discuss (issue branch), pr-work (PR branch at expected) or review (PR head).
  // Returns {diverged: {ours, theirs}} when the checkout and GitHub both have new commits.
  async function checkout({kind,number,branch='agent/issue-'+number,expected='',edit=false}){
    await sync(kind==='review'?number:null);
    const name=/^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(await host('ls-remote','--symref',url,'HEAD'))?.[1];
    if(!name)throw Error('Could not read the default branch from GitHub.');
    const {stdout}=await inside(['sh','-ec',prepareScript,'prepare',kind,String(number),branch,expected,name,edit?'yes':'no'],['-w',dir]);
    const [,ours,theirs]=/^DIVERGED ([a-f0-9]{40}) ([a-f0-9]{40})$/m.exec(stdout)||[];
    return ours?{diverged:{ours,theirs}}:{};
  }
  // Copies one commit out of the checkout. Its ID identifies its content, so
  // this is exactly the commit that passed the checks.
  async function collect(sha){
    if(!SHA.test(sha))throw Error('Invalid commit.');
    await open();
    await host('-c','protocol.ext.allow=always','fetch','-q','--no-tags','--no-write-fetch-head',peer+'upload-pack .',sha);
  }
  const changes=async(sha,base,expected)=>ciChanges(await host(...ciDiff(base,sha)),expected?await host(...ciDiff(expected,sha)):undefined);
  // approved: the key of the CI changes you accepted. Checked again here, on
  // the host, because GitHub accepts them from a token with the workflow scope.
  async function push({sha,branch,base,expected,approved}){
    await collect(sha);
    const {files,key}=await changes(sha,base,expected);
    if(key&&key!==approved)throw Error('CI files changed without your approval: '+files.join(', ')+'. Run the security checks again.');
    await host('push','-q',url,sha+':refs/heads/'+branch);
  }
  return {sync,checkout,push};
}
