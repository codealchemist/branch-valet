#!/usr/bin/env node
// node tools/hand-over.mjs <owner/repo> <issue> <from> <to>
// Gives the work that an agent left on an issue to the other one. Each agent has a volume of
// its own, so a new label alone starts from zero. The work of the first agent stays as it is.
// See docs/commands.md.
import {execFile,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {recordsRoot,stateRoot} from '../src/state-root.mjs';

const exec=promisify(execFile),AGENTS=['claude','codex'],REF='refs/branch-valet/hand-over';
const git='git() { command git --no-replace-objects -c core.hooksPath=/dev/null -c core.fsmonitor=false -c commit.gpgsign=false "$@"; }\n';
const idle=`for link in /proc/[0-9]*/cwd; do
  case "$(readlink "$link" 2>/dev/null)/" in "$1"/*) echo "An agent is still working in $1. Stop it first." >&2; exit 1;; esac
done
cd "$1" 2>/dev/null || { echo "There is no work on this issue." >&2; exit 1; }
`;
// One commit with everything, also what was not committed. It does not touch the branch,
// the index or the files.
const collect=git+idle+`[ "$(git branch --show-current)" = "$2" ] || { echo "The work is not on the branch $2." >&2; exit 1; }
if git rev-parse -q --verify MERGE_HEAD >/dev/null; then echo "The work has an open merge." >&2; exit 1; fi
commit=$(git rev-parse HEAD)
if [ -n "$(git status --porcelain)" ]; then
  index=$(mktemp); trap 'rm -f "$index"' EXIT
  cp -p "$(git rev-parse --git-path index)" "$index"
  GIT_INDEX_FILE="$index" git add -A
  GIT_INDEX_FILE="$index" git rm -r -q --cached --ignore-unmatch -- node_modules
  tree=$(GIT_INDEX_FILE="$index" git write-tree)
  # The same work gives the same commit, so a copy that stopped halfway can run again.
  date=$(git log -1 --format=%cI)
  commit=$(GIT_AUTHOR_DATE="$date" GIT_COMMITTER_DATE="$date" git commit-tree "$tree" -p HEAD -m "Unfinished work of $3, kept for the next agent")
fi
git update-ref ${REF} "$commit"
echo "$commit"`;
const receive=git+`mkdir -p "$1"
`+idle+`bundle=$(mktemp); trap 'rm -f "$bundle"' EXIT
cat > "$bundle"
[ -d .git ] || git init -q
git fetch -q --no-tags "$bundle" "+${REF}:${REF}"
[ "$(git rev-parse ${REF})" = "$3" ] || { echo "The copy is not complete." >&2; exit 1; }
if git rev-parse -q --verify HEAD >/dev/null; then
  [ -z "$(git status --porcelain)" ] || { echo "The other agent has unsaved work of its own on this issue." >&2; exit 1; }
  git merge-base --is-ancestor HEAD "$3" || { echo "The other agent has commits of its own on this issue." >&2; exit 1; }
  if git show-ref --verify --quiet "refs/heads/$2"; then
    git merge-base --is-ancestor "refs/heads/$2" "$3" || { echo "The other agent has commits of its own on this issue." >&2; exit 1; }
  fi
fi
git checkout -q -B "$2" "$3"
git rev-parse HEAD`;

const hash=text=>createHash('sha256').update(text).digest('hex');
const json=(...path)=>{try{return JSON.parse(readFileSync(join(...path),'utf8'));}catch(error){if(error.code==='ENOENT')return {};throw error;}};
// What this computer saved: the state of the work, and the repository of each container.
const saved=(repo,number)=>({state:json(recordsRoot(),hash(repo),'issue-'+Number(number),'state.json'),owner:agent=>json(stateRoot(),'agent-repos',agent+'.json').repo});

export async function handOver({repo,number,from,to,records=saved,docker='docker',gh=args=>exec('gh',args,{timeout:30000}),say=console.log}){
  if(!/^[-\w.]+\/[-\w.]+$/.test(repo||'')||!/^\d+$/.test(number||'')||!AGENTS.includes(from)||!AGENTS.includes(to)||from===to)
    throw Error('Usage: node tools/hand-over.mjs <owner/repo> <issue> claude|codex claude|codex');
  const {state,owner}=records(repo,number);
  if(state.pending)throw Error('The work waits for a decision of yours. Answer it with U first.');
  if(!state.held)throw Error('The work on this issue is not stopped.');
  // A container of another repository is emptied when its next work starts, with this copy.
  for(const agent of [from,to])if(owner(agent)?.toLowerCase()!==repo.toLowerCase())throw Error('The '+agent+' container belongs to '+(owner(agent)||'no repository')+'. Open the console of '+repo+' and start '+agent+' from Containers first.');
  const dir='/workspace/'+hash(repo).slice(0,20)+'/issue-'+Number(number)+'-work',branch='agent/issue-'+number,inside=(agent,script,...args)=>['exec','-i','-w','/','branch-valet-agent-'+agent,'sh','-ec',script,'hand-over',dir,...args];
  const failed=error=>{throw Error(String(error.stderr||error.message).trim().slice(-600));};
  const {stdout}=await exec(docker,inside(from,collect,branch,from),{timeout:120000}).catch(failed),sha=stdout.trim();
  if(!/^[a-f0-9]{40}$/.test(sha))throw Error('Unexpected answer of the container.');
  // Only Git objects travel: no settings, hooks or files that Git ignores.
  const source=spawn(docker,['exec','-w',dir,'branch-valet-agent-'+from,'git','-c','core.hooksPath=/dev/null','bundle','create','-q','-',REF],{stdio:['ignore','pipe','pipe']});
  const target=spawn(docker,inside(to,receive,branch,sha),{stdio:['pipe','pipe','pipe']});
  let out='',errors='';target.stdout.on('data',data=>{out+=data;});for(const child of [source,target])child.stderr.on('data',data=>{errors+=data;});
  const closed=child=>new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  target.stdin.on('error',()=>{});
  const [sent,received]=await Promise.all([closed(source),closed(target),pipeline(source.stdout,target.stdin).catch(()=>{})]);
  if(received||sent||out.trim()!==sha)throw Error(errors.trim().slice(-600)||'The copy failed.');
  await gh(['issue','edit',number,'--repo',repo,'--add-label','agent:'+to,'--remove-label','agent:'+from]);
  say('The work of '+from+' on issue #'+number+' is now with '+to+' ('+sha.slice(0,8)+'), and the label says agent:'+to+'. Refresh the console and press w on the issue.');
  return sha;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [repo,number,from,to]=process.argv.slice(2);
  handOver({repo,number,from,to}).catch(error=>{console.error(error.message);process.exitCode=1;});
}
