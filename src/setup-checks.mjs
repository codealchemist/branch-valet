// What BranchValet needs on this computer and what is there. Everything here only reads.
// The commands that install something are a fixed list: nothing comes from a repository or
// from the network. See docs/first-run.md.
import {execFile} from 'node:child_process';
import {accessSync,constants,existsSync} from 'node:fs';
import {delimiter,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {MINIMUM,versionProblem} from './docker-version.mjs';
import {labelPlan} from './labels.mjs';
import {askShell,notFound} from './new-terminal.mjs';
import {canWrite} from './project.mjs';
import {gitWarning} from './push-size.mjs';
import {toolImages} from './tool-images.mjs';
import {NAME,installed} from './updates.mjs';
import {adapters,agentName,authVolume,providers} from './agent-adapters.mjs';
import {listsModels,readModels} from './account-models.mjs';
import {modelNames} from './agent-models.mjs';
import {signedIn} from './sign-in.mjs';

const exec=promisify(execFile);
const quiet=async(file,args,timeout=15000)=>(await exec(file,args,{timeout,maxBuffer:16<<20})).stdout.trim();
export const runtime=fileURLToPath(new URL('../tools/agent-sandbox/bin/agent-runtime.sh',import.meta.url));
export const signInScript=fileURLToPath(new URL('../tools/agent-sandbox/bin/sign-in.sh',import.meta.url));

// brew: what Homebrew installs. page: the official instructions to do it by hand.
export const PROGRAMS={
  git:{name:'Git',why:'reads and pushes the work',brew:['install','git'],upgrade:['upgrade','git'],page:'https://git-scm.com/downloads/mac'},
  gh:{name:'GitHub CLI',why:'talks to GitHub with your account',brew:['install','gh'],upgrade:['upgrade','gh'],page:'https://cli.github.com'},
  docker:{name:'Docker Desktop',why:'runs the agents, the checks and the tests',brew:['install','--cask','docker-desktop'],upgrade:['upgrade','--cask','docker-desktop'],page:'https://docs.docker.com/desktop/setup/install/mac-install/',
    note:'Free for personal use and small companies, paid for larger ones. You accept its terms in the app.',optional:'Without Docker, the agents cannot work and nothing can be pushed. The console still shows issues and pull requests.'},
  python:{name:'Python 3',why:'opens discussions with agents',brew:['install','python'],page:'https://www.python.org/downloads/macos/',optional:'Without Python, discussions with agents do not open. Everything else works.'}
};
const DOCKER_APP='/Applications/Docker.app';
// Homebrew and Docker Desktop can be installed and not yet in the PATH of this terminal.
export function completePath(env=process.env,exists=existsSync,platform=process.platform){
  if(platform!=='darwin')return;
  const folders=(env.PATH||'').split(delimiter);
  for(const [folder,program] of [['/opt/homebrew/bin','brew'],['/usr/local/bin','brew'],[DOCKER_APP+'/Contents/Resources/bin','docker']])
    if(!folders.includes(folder)&&exists(join(folder,program)))folders.push(folder);
  env.PATH=folders.join(delimiter);
}
export function which(program,env=process.env){
  for(const folder of (env.PATH||'').split(delimiter).filter(Boolean))
    try{const file=join(folder,program);accessSync(file,constants.X_OK);return file;}catch{}
  return '';
}
// Without Apple's developer tools, /usr/bin/git and /usr/bin/python3 only open a window that
// offers to install them. xcode-select answers without a window.
async function present(program,{run,find,platform}){
  const file=find(program);
  if(!file)return false;
  if(platform==='darwin'&&dirname(file)==='/usr/bin')return run('xcode-select',['-p']).then(()=>true,()=>false);
  return true;
}

const MODELS=':models';
const ok=detail=>({state:'ok',detail}),missing=(detail,more)=>({state:'missing',detail,...more});
const firstLine=error=>String(error.stderr||error.message).trim().split('\n').at(-1).slice(0,200);
// Checks one step. again has the results so far, because agents need Docker first.
export function checks({project={},agents=[],run=quiet,find=which,platform=process.platform,exists=existsSync,database=async()=>(await import('./security.mjs')).advisories.current(),shared=async()=>[],command=process.argv[1],terminal=async()=>installed()?askShell(NAME):null,models=readModels}={}){
  const tools={run,find,platform},exist=(...args)=>run('docker',args).then(()=>true,error=>{
    if(/no such/i.test(String(error.stderr||error.message)))return false;
    throw error;
  });
  const all={
    // An installed copy also has to be there in the next terminal.
    async node(){
      const missing=notFound(NAME,command,await terminal());
      return missing?{state:'warning',detail:process.versions.node+' · '+missing.short}:ok(process.versions.node);
    },
    async git(){
      if(!await present('git',tools))return missing('not installed');
      const version=(await run('git',['--version'])).replace(/^git version /,''),warning=await gitWarning(async(file,args)=>({stdout:await run(file,args)}),platform);
      return warning?{state:'warning',detail:version+' · '+warning}:ok(version);
    },
    async gh(){
      if(!await present('gh',tools))return missing('not installed');
      // Reading whole lists needs this option.
      if(!/--slurp/.test(await run('gh',['api','--help'])))return missing('too old',{old:true});
      try{return ok('signed in as '+await run('gh',['api','user','--jq','.login']));}
      catch(error){
        if(/error connecting|dial tcp|no such host/i.test(String(error.stderr)))return {state:'warning',detail:'GitHub did not answer, so the sign-in was not checked'};
        return missing('not signed in',{signIn:true});
      }
    },
    async docker(){
      const app=platform==='darwin'&&exists(DOCKER_APP);
      if(!app&&!await present('docker',tools))return missing('not installed');
      let answer;
      try{answer=await run('docker',['version','--format','{{.Server.Version}}|{{.Server.Platform.Name}}']);}
      catch{return missing('installed, not running',{stopped:true,app});}
      const problem=versionProblem(...answer.split('|'));
      return problem?missing(problem,{old:true}):ok((/Docker Desktop \S+/.exec(answer)?.[0].slice(15)||answer.split('|')[0])+' · running');
    },
    async python(){
      return await present('python3',tools)?ok((await run('python3',['--version'])).replace(/^Python /,'')):missing('not installed');
    },
    async images(){
      const image=process.env.AGENT_SANDBOX_IMAGE||'branch-valet-agent-sandbox:local',local=agents.filter(agent=>providers.includes(agent));
      const all=await Promise.all([image,...local.flatMap(agent=>['branch-valet-agent-'+agent+':local','branch-valet-egress-proxy:'+agent])].map(name=>exist('image','inspect',name)));
      // An older one is rebuilt when its agent starts from the console.
      return all.every(Boolean)?ok('built'):missing('not built yet');
    },
    async security(){
      const images=await Promise.all(toolImages.map(name=>exist('image','inspect',name)));
      return images.every(Boolean)&&await database()?ok('downloaded'):missing('not downloaded yet');
    },
    ...Object.fromEntries(providers.flatMap(id=>[[id,()=>account(id)],[id+MODELS,()=>offer(id)]])),
    async labels(){
      if(!canWrite(project.permission))return {state:'blocked',detail:'your GitHub account cannot write in this repository'};
      const {create,edit}=await labelPlan(project.repo,args=>run('gh',args),...await shared());
      return create.length||edit.length?missing([create.length&&create.length+' to create',edit.length&&edit.length+' to change'].filter(Boolean).join(' · ')):ok('all there');
    }
  };
  // Never starts a container only to look. A saved sign-in is checked when its agent starts.
  async function account(agent){
    const name='branch-valet-agent-'+agent,state=await run('docker',['container','inspect','--format','{{.State.Status}}',name]).catch(()=>'');
    if(state==='running'){
      const found=await signedIn(agent,args=>run('docker',args));
      return found===null?{state:'warning',detail:'Docker did not answer, so the sign-in was not checked'}:found?ok('signed in'):missing('not signed in');
    }
    return await savedSignIn(agent,run)?ok('set up before · checked when it starts'):missing('not set up yet');
  }
  // Which models the account offers. Reading them uses nothing, and never holds up the setup.
  async function offer(agent){
    const uses=modelNames(agent);
    if(!listsModels(agent))return ok(uses+' · its tool cannot list others');
    if(await run('docker',['container','inspect','--format','{{.State.Status}}','branch-valet-agent-'+agent]).catch(()=>'')!=='running')return ok(uses+' · read when it starts');
    try{const {models:found}=await models(agent);return ok(modelNames(agent)+' · your account offers '+found.length);}
    catch{return {state:'warning',detail:uses+' · the models of your account were not read'};}
  }
  return id=>all[id]().catch(error=>({state:'failed',detail:firstLine(error)}));
}
export async function savedSignIn(agent,run=quiet){
  const names=[authVolume(agent),...(adapters.get(agent).signIn.volume?[]:['branch-valet-agent-'+agent+'-home'])];
  return (await Promise.all(names.map(name=>run('docker',['volume','inspect',name]).then(()=>true,()=>false)))).some(Boolean);
}
// The steps for a choice of agents, in the order in which they are done.
export function stepsFor(agents,repo){
  const local=agents.filter(agent=>providers.includes(agent));
  return [
    {id:'node',name:'Node.js'},{id:'git',name:'Git'},{id:'gh',name:'GitHub CLI'},{id:'docker',name:'Docker Desktop'},{id:'python',name:'Python 3'},
    {id:'images',name:'Docker images',needs:'docker'},{id:'security',name:'Security tools',needs:'images'},
    ...local.flatMap(agent=>[{id:agent,name:agentName(agent)+' sign-in',needs:'images'},{id:agent+MODELS,name:agentName(agent)+' models',needs:agent}]),
    ...(repo?[{id:'labels',name:'Labels on GitHub',needs:'gh'}]:[])
  ];
}
export {MINIMUM};
