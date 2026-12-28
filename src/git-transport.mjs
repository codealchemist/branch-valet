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
import {archiveCommand} from './commit-archive.mjs';
import {POLICY,acceptedHashes,describe,inspectFiles,isSecret,maskDiff,ownSettings,parsePolicy,readText,valueHash} from './privacy.mjs';
import {checkSize,measure,refused} from './push-size.mjs';

const exec=promisify(execFile);
const hash=text=>createHash('sha256').update(text).digest('hex');
const SHA=/^[a-f0-9]{40}$/;
// Files that run in CI with repository access.
export const ciPaths=['.github/workflows','.github/actions'];
// The change that the Security step reads. --text, because Git leaves out a file that it
// takes for binary, and a .gitattributes file can say that of any file.
export const securityDiff=(from,to)=>['diff','--no-color','--text','--no-ext-diff','--no-textconv','--no-renames','--src-prefix=a/','--dst-prefix=b/','--unified=0',from,to,'--'];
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
git config user.name "BranchValet"
git config user.email "branch-valet@users.noreply.github.com"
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
  # Git refuses to switch during a merge, even to the same branch.
  [ "$(git branch --show-current)" = "$branch" ] || git switch -q "$branch"
  if git show-ref --verify --quiet "refs/remotes/origin/$branch"; then align "$(git rev-parse "refs/remotes/origin/$branch")"; fi
elif git show-ref --verify --quiet "refs/remotes/origin/$branch"; then git switch -q --no-track -c "$branch" "refs/remotes/origin/$branch"
else git switch -q --no-track -c "$branch" "refs/remotes/origin/$default"; fi
`;

const zero=text=>String(text).split('\0');
const state=()=>process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet');
// The private bare repository of a GitHub repository.
export function bareRepository({repo,run,root}){
  if(!/^[-\w.]+\/[-\w.]+$/.test(repo))throw Error('Invalid repository.');
  const url='https://github.com/'+repo+'.git',bare=join(root,'git',hash(repo)+'.git');
  const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'};
  const host=async(...args)=>(await run('git',['--git-dir='+bare,'-c','core.hooksPath=/dev/null',
    '-c','credential.helper=','-c','credential.helper=!gh auth git-credential',...args],{timeout:300000,maxBuffer:256<<20,env})).stdout;
  const open=()=>run('git',['init','-q','--bare',bare],{timeout:30000,env});
  const exists=id=>host('cat-file','-e',id+'^{commit}').then(()=>true,()=>false);
  // Runs a Git command that reads its input from a pipe, so that private values
  // never show up in the process list.
  async function feed(args,input,options={}){
    const task=run('git',['--git-dir='+bare,...args],{timeout:300000,maxBuffer:256<<20,env,...options});
    task.child.stdin.on('error',()=>{});
    task.child.stdin.end(input);
    return (await task).stdout;
  }
  // Names and addresses in the published history are the collaborators.
  async function collaborators(published){
    const names=new Set(),emails=new Set();
    if(published.length)for(const line of (await host('log','--format=%an%x00%ae%x00%cn%x00%ce',...published)).split('\n')){
      const [author,email,committer,mail]=zero(line);
      for(const name of [author,committer])if(name?.trim().includes(' ')&&!/\[bot\]|^github|\b(?:bot|actions?)\b/i.test(name))names.add(name.trim());
      for(const address of [email,mail])if(address)emails.add(address);
    }
    return {people:[...names].slice(0,2000),emails:[...emails]};
  }
  // Finds which values are already in the published files.
  async function already(values,tips){
    const found=new Set(),lines=values.filter(value=>value&&!/[\n\0]/.test(value));
    if(!lines.length||!tips.length)return found;
    // Exit 1 means that nothing matched.
    const text=await feed(['grep','-h','-F','--text','-f','-',...tips],lines.join('\n')+'\n').catch(error=>{if(error.code===1)return '';throw error;});
    for(const value of lines)if(text.includes(value))found.add(value);
    return found;
  }
  // The owner's policy comes from a base branch. A change counts after its merge.
  const policyAt=async base=>parsePolicy(await host('show',base+':'+POLICY).catch(()=>''));
  return {path:bare,url,host,open,exists,feed,collaborators,already,policyAt};
}
const BLOB_LIMIT=20<<20;
// Without a container, the commits are made here in the bare repository: see release.mjs.
export function gitTransport({repo,container,dir,run=exec,scan,root=state()}){
  if(container!==null&&!/^[-\w.]+$/.test(container)||!/^\/[-\w./]+$/.test(dir))throw Error('Invalid checkout.');
  const {path,url,host,open,exists,feed,collaborators,already,policyAt}=bareRepository({repo,run,root});
  // Each checkout has its own refs, so parallel tasks never contend for them.
  const space='refs/dispatch/'+hash((container??'')+dir).slice(0,16)+'/';
  const inside=(args,options=[])=>run('docker',['exec',...options,'-e','GIT_CONFIG_COUNT=1','-e','GIT_CONFIG_KEY_0=core.hooksPath','-e','GIT_CONFIG_VALUE_0=/dev/null',
    container,...args],{timeout:180000,maxBuffer:8<<20});
  const peer='ext::docker exec -i -w '+dir+' '+container+' git -c core.hooksPath=/dev/null -c receive.autogc=false -c uploadpack.allowAnySHA1InWant=true ';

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
  // Puts a branch that only this computer has back into a new checkout.
  async function restore(ref,branch){
    await sync();
    await host('check-ref-format','--branch',branch);
    await host('-c','protocol.ext.allow=always','push','-q',peer+'receive-pack .',ref+':refs/heads/'+branch);
    await inside(['git','switch','-q',branch],['-w',dir]);
  }
  // Copies one commit out of the checkout. Its ID identifies its content, so
  // this is exactly the commit that passed the checks.
  async function collect(sha){
    if(!SHA.test(sha))throw Error('Invalid commit.');
    await open();
    if(container===null)return;
    await host('-c','protocol.ext.allow=always','fetch','-q','--no-tags','--no-write-fetch-head',peer+'upload-pack .',sha);
  }
  // Runs a Git command here, never in the checkout, where the agent can change the
  // configuration and the attributes that decide what Git shows. Every commit that args
  // name is copied first. Its ID identifies its content, so the checkout can only
  // refuse it. GitHub is asked for one that the checkout does not have.
  async function read(...args){
    for(const id of new Set(args.flatMap(arg=>/^\^?([a-f0-9]{40})(?![a-f0-9])/.exec(arg)?.[1]||[])))
      if(!await exists(id))await collect(id).catch(error=>host('fetch','-q','--no-tags','--no-write-fetch-head',url,id).catch(()=>{throw error;}));
    return (await host('--no-replace-objects',...args)).trim();
  }
  // What GitHub had on a branch when this checkout was last synchronized, or ''.
  const remote=branch=>host('rev-parse','-q','--verify',space+'heads/'+branch).then(out=>out.trim(),()=>'');
  // The command that writes the files of a commit for a test container.
  async function archive(sha){await collect(sha);return archiveCommand(path,sha);}
  const changes=async(sha,base,expected)=>ciChanges(await host(...ciDiff(base,sha)),expected?await host(...ciDiff(expected,sha)):undefined);
  // Reads file versions by ID. A version over the limit comes back as null.
  async function blobs(ids){
    const found=new Map(),wanted=[...new Set(ids)].filter(id=>!/^0+$/.test(id));
    if(!wanted.length)return found;
    const sizes=(await feed(['cat-file','--batch-check=%(objectname) %(objecttype) %(objectsize)'],wanted.join('\n')+'\n')).trim().split('\n').map(line=>line.split(' '));
    let batch=[],total=0;
    async function flush(){
      if(!batch.length)return;
      const data=await feed(['cat-file','--batch=%(objectname) %(objectsize)'],batch.join('\n')+'\n',{encoding:'buffer'});
      for(let at=0;at<data.length;){
        const end=data.indexOf(10,at),[id,size]=data.toString('latin1',at,end).split(' '),length=Number(size);
        if(!Number.isInteger(length))throw Error('Could not read a file version for the privacy check.');
        found.set(id,data.subarray(end+1,end+1+length));at=end+2+length;
      }
      batch=[];total=0;
    }
    for(const [id,type,size] of sizes){
      if(type!=='blob')throw Error('Could not read a file version for the privacy check.');
      if(Number(size)>BLOB_LIMIT){found.set(id,null);continue;}
      if(total+Number(size)>100<<20)await flush();
      batch.push(id);total+=Number(size);
    }
    await flush();
    return found;
  }
  // Every file version, message and author that pushing sha would publish. The
  // final diff is not enough: it hides what one commit adds and a later one deletes.
  async function unpublished(sha,published){
    const files=[];
    const commits=(await host('rev-list','--reverse',sha,'--not',...published)).split('\n').filter(Boolean);
    const versions=[];
    for(const commit of commits){
      // For a merge, -c lists only the files that differ from every parent.
      const parts=zero(await host('diff-tree','-r','--root','-c','--raw','-z','--no-abbrev','--no-renames','--no-commit-id',commit));
      for(let i=0;i+1<parts.length;i+=2){
        const fields=parts[i].replace(/^:+/,'').split(' '),parents=(fields.length-3)/2;
        const mode=fields[parents],ids=fields.slice(parents+1,parents*2+2),id=ids.pop();
        // Deleted files and submodule links publish no content. Without its settings,
        // BranchValet goes back to the defaults, so that is a change to look at.
        if(mode==='000000'&&ownSettings(parts[i+1]))files.push({commit,path:parts[i+1],id,deleted:true,buffer:Buffer.from('(deleted)'),before:[]});
        if(mode==='000000'||mode==='160000')continue;
        const old=ids.filter((_,n)=>!['000000','160000'].includes(fields[n]));
        versions.push({commit,path:parts[i+1],id,old});
      }
    }
    const content=await blobs(versions.flatMap(({id,old})=>[id,...old]));
    for(const {commit,path,id,old} of versions){
      if(!content.has(id))throw Error('Could not read '+path+' for the privacy check.');
      files.push({commit,path,id,buffer:content.get(id),before:old.map(item=>content.get(item)).filter(Boolean)});
    }
    for(const commit of commits){
      const [author,email,committer,mail,...message]=zero(await host('show','-s','--format=%an%x00%ae%x00%cn%x00%ce%x00%B',commit));
      files.push({commit,place:'Commit message',buffer:Buffer.from(message.join('\0')),before:[]});
      files.push({commit,place:'Commit author',buffer:Buffer.from([...new Set([author+' <'+email+'>',committer+' <'+mail+'>'])].join('\n')),before:[]});
    }
    return files;
  }
  // texts: [{place, scope, text}] that will be posted next to the commits.
  async function privacy({sha,base,expected,texts=[],onWait}){
    await collect(sha);
    // Only commits read from GitHub count as published. The refs of this
    // checkout in the bare repository are written by sync() alone.
    const refs=(await host('for-each-ref','--format=%(objectname)',space)).split('\n').filter(Boolean);
    const tips=[];
    for(const id of new Set([base,expected].filter(Boolean)))if(await exists(id))tips.push(id);
    const published=[...new Set([...tips,...refs])];
    // First, because a push that is too large is not worth checking or testing.
    const size=await measure(feed,sha,published);
    checkSize(size);
    const files=[...await unpublished(sha,published),...texts.map(({place,scope,text})=>({place,scope,buffer:Buffer.from(String(text||'')),before:[]}))];
    const policy=await policyAt(base);
    const findings=await inspectFiles(files,{...await collaborators(tips),policy,known:values=>already(values,tips),scan,label:repo+' privacy scan',onWait});
    return {findings,problems:policy.problems,size};
  }
  // approved: the key of the CI changes you accepted. Checked again here, on
  // the host, because GitHub accepts them from a token with the workflow scope.
  // cleared: the keys of the privacy findings you accepted. Everything the push
  // and its texts would publish is scanned again right before it.
  async function push({sha,branch,base,expected,approved,cleared=[],texts,onWait}){
    const known=new Set(cleared),{findings,size}=await privacy({sha,base,expected,texts,onWait}),open=findings.filter(item=>!known.has(item.key));
    if(open.length)throw Error('Private data without your approval: '+open.slice(0,5).map(describe).join('; ')+(open.length>5?' and '+(open.length-5)+' more':'')+'. Run the security checks again.');
    const {files,key}=await changes(sha,base,expected);
    if(key&&key!==approved)throw Error('CI files changed without your approval: '+files.join(', ')+'. Run the security checks again.');
    try{await host('push','-q',url,sha+':refs/heads/'+branch);}
    catch(error){throw await refused(error,size);}
  }
  return {space,sync,checkout,restore,read,remote,archive,privacy,push};
}

// Reads what a finding of a paused push is about from the bare repository, which the
// privacy check filled. The agent cannot change what this shows, and its container
// does not have to run.
const DIFF_LIMIT=2<<20,EMPTY_TREE='4b825dc642cb6eb9a060e54bf8d69288fbee4904';
export function findingReader({repo,run=exec,root=state()}){
  const {host,feed,exists,collaborators}=bareRepository({repo,run,root});
  const file=(commit,path)=>feed(['cat-file','blob',commit+':'+path],'',{encoding:'buffer'});
  async function check(item){
    if(!SHA.test(item.commit||''))throw Error('This finding is not in a file of a commit.');
    if(!await exists(item.commit))throw Error('The commit is no longer on this computer. Run the privacy check again.');
  }
  // reveal shows personal data. Keys and credentials always stay masked.
  async function diff(item,state,{reveal=false}={}){
    await check(item);
    const {pending}=state,{commit,path}=item,buffer=await file(commit,path).catch(error=>{if(ownSettings(path))return Buffer.alloc(0);throw error;}),{text}=readText(buffer);
    const near=pending.items.filter(other=>other.commit===commit&&other.path===path);
    const hidden=[...(pending.secrets||[]),...acceptedHashes(state),...pending.items.filter(other=>!reveal||isSecret(other)).map(other=>other.hash)];
    // The whole file is the secret, such as an .env file.
    if(!ownSettings(path)&&(near.some(other=>isSecret(other)&&!other.line)||[text,buffer.toString('base64')].some(value=>hidden.includes(valueHash(value)))))
      throw Error('The whole file is a key or a credential, so its contents are not shown.');
    const parent=await host('rev-parse','--verify','-q',commit+'^1').then(out=>out.trim(),()=>EMPTY_TREE);
    const raw=await host('--literal-pathspecs','diff','--no-ext-diff','--no-textconv','--no-renames',parent,commit,'--',path);
    if(raw.length>DIFF_LIMIT)throw Error('This diff is over 2 MB, too large to show here.');
    const tips=[];
    for(const id of new Set([pending.base,pending.expected].filter(id=>SHA.test(id||''))))if(await exists(id))tips.push(id);
    return maskDiff(raw,{text,...await collaborators(tips),hidden,places:near.filter(other=>other.line&&other.context!==undefined&&(!reveal||isSecret(other)))});
  }
  async function image(item){await check(item);return file(item.commit,item.path);}
  return {diff,image};
}

// Checks text before the host posts it on GitHub: issues, reviews and reports.
// Same rules, scanner and policy as a push. check() returns the findings without
// your approval, and remove() takes rejected values out of a text. The values
// stay in this process.
export function textPrivacy({repo,run=exec,scan,root=state(),now=Date.now}){
  const {url,host,open,collaborators,already,policyAt}=bareRepository({repo,run,root});
  const contexts=new Map();
  // Both consoles can update a ref at the same moment, so a failure is tried again.
  async function fetchTip(source){
    const ref='refs/dispatch/texts/'+hash(source).slice(0,16);
    const get=()=>host('fetch','-q','--no-tags','--no-write-fetch-head',url,'+'+source+':'+ref);
    await get().catch(get);
    return (await host('rev-parse','--verify',ref)).trim();
  }
  async function readContext(branch,pull){
    await open();
    let source=branch&&'refs/heads/'+branch;
    if(!source){
      const refs=await host('ls-remote','--symref',url,'HEAD');
      // A repository without commits has no policy, files or history yet.
      if(!refs.trim())return {tips:[],people:{people:[],emails:[]},policy:parsePolicy('')};
      source=/^ref: (refs\/heads\/\S+)\tHEAD$/m.exec(refs)?.[1];
      if(!source)throw Error('Could not read the default branch from GitHub.');
    }
    const base=await fetchTip(source),tips=[base,...(pull?[await fetchTip('refs/pull/'+Number(pull)+'/head')]:[])];
    return {tips,people:await collaborators(tips),policy:await policyAt(base)};
  }
  // Kept for a minute, so creating several issues reads GitHub once.
  function context(branch,pull){
    const key=JSON.stringify([branch,pull]),saved=contexts.get(key);
    if(saved&&now()-saved.time<60000)return saved.value;
    const value=readContext(branch,pull);
    contexts.set(key,{time:now(),value});
    value.catch(()=>contexts.delete(key));
    return value;
  }
  // branch: the base branch of the PR, or nothing for the default branch.
  // cleared: the finding keys you accepted for these texts.
  return async function check({texts,branch,pull,cleared=[],onWait}){
    const {tips,people,policy}=await context(branch,pull),values=new Map(),known=new Set(cleared);
    const findings=await inspectFiles(texts.map(({place,scope,text})=>({place,scope,buffer:Buffer.from(String(text)),before:[]})),
      {...people,policy,known:list=>already(list,tips),scan,label:repo+' privacy scan',onWait,values});
    return {items:findings.filter(item=>!known.has(item.key)),problems:policy.problems,
      remove:(text,keys)=>keys.flatMap(key=>[...(values.get(key)||[])]).sort((a,b)=>b.length-a.length)
        .reduce((left,value)=>left.replaceAll(value,'[removed]'),text)};
  };
}
