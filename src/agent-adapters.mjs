// The agents that BranchValet can use, one folder each in tools/agent-sandbox/agents/adapters.
// They come only with the program: neither a repository nor a personal folder can add one.
// The rest of the code asks an adapter what its agent can do, never which agent it is.
// See docs/adding-an-agent.md.
import {existsSync,readFileSync,readdirSync} from 'node:fs';

export const EFFORTS=['low','medium','high','xhigh','max'];
const LEVELS=['light','standard','deep'];
const TURNS=['model','edit','discussion','report','draft','errorMessage','finalMessage'];
const DOMAIN=/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
// Agents never reach GitHub by themselves: this computer checks what they made, then pushes it.
const GITHUB=/(?:^|\.)(?:github\.com|github\.io|githubusercontent\.com|githubassets\.com|ghcr\.io|github\.dev)$/;
export const isDomain=name=>DOMAIN.test(name);
export const isGithub=name=>GITHUB.test(name);
// These words already mean something else in labels, answers and names of images.
export const validAdapterId=id=>/^[a-z][a-z0-9-]{0,31}$/.test(id)&&!['human','either','sandbox','constructor','prototype'].includes(id);

const text=value=>typeof value==='string'&&Boolean(value.trim());
const words=value=>Array.isArray(value)&&value.length>0&&value.every(word=>/^[\w./=:-]+$/.test(word));
// The manifest can only hold these names, so that no adapter asks for a mount, a port or
// another option of Docker.
const NAMES={
  container:['type','default','name','tool','color','key','about','guide','bin','skills','network','signIn','models','nestedSandbox'],
  github:['type','default','name','color','key','about']
};

export function checkAdapter(id,manifest,commands={},has=()=>true){
  const fail=reason=>{throw Error('The adapter of '+id+' is not valid: '+reason+'.');};
  if(!validAdapterId(id))fail('its folder needs a name of lowercase letters, digits and hyphens');
  const {type='container',network,signIn,models}=manifest,known=NAMES[type];
  if(!known)fail('"type" is container or github');
  const other=Object.keys(manifest).find(name=>!known.includes(name));
  if(other)fail('"'+other+'" is not part of an adapter');
  for(const name of ['name','about'])if(!text(manifest[name]))fail('"'+name+'" is missing');
  // Reviews start with this name, and labels and answers hold the folder's.
  if(manifest.name.toLowerCase()!==id)fail('"name" must be the name of its folder, with your capitals');
  if(!/^[0-9A-F]{6}$/.test(manifest.color||''))fail('"color" is a color such as 2DA44E');
  if(manifest.key!==undefined&&!/^[a-zA-Z]$/.test(manifest.key))fail('"key" is one letter');
  if(manifest.default!==undefined&&typeof manifest.default!=='boolean')fail('"default" is true or false');
  if(type==='github')return;
  if(!text(manifest.guide))fail('"guide" says which work it is good at');
  // The usage reader and the start script know the tool by the name of its folder.
  if(!words(manifest.bin)||!manifest.bin.includes(id)||!manifest.bin.every(name=>/^[\w-]+$/.test(name)))fail('"bin" lists its programs, and one is called '+id);
  if(manifest.skills!==undefined&&(!Array.isArray(manifest.skills)||!manifest.skills.every(folder=>/^\.[\w-]+(?:\/[\w-]+)*$/.test(folder))))fail('"skills" lists hidden folders of a repository, such as .agents/skills');
  const hosts=['model','auth','service'].flatMap(name=>network?.[name]||[]);
  if(!network||Object.keys(network).some(name=>!['model','auth','service'].includes(name)||!Array.isArray(network[name]))||!network.model?.length)fail('"network" has lists of hosts: model, auth and service');
  for(const host of hosts){
    if(!isDomain(host))fail('"'+host+'" is not the exact name of a host');
    if(isGithub(host))fail('agents cannot reach '+host);
  }
  if(!words(signIn?.command)||signIn.command.length<2||!words(signIn.check)||Object.keys(signIn).some(name=>!['command','check','volume'].includes(name)))fail('"signIn" needs "command" and "check"');
  if(signIn.volume&&(!/^\/home\/agent\/\.[\w-]+$/.test(signIn.volume.path||'')||!/^[A-Z_]+_AUTH_VOLUME$/.test(signIn.volume.env||'')||Object.keys(signIn.volume).length!==2))fail('"signIn.volume" has "path", a folder in /home/agent, and "env"');
  for(const level of LEVELS)if(!/^[\w.:[\]-]+$/.test(models?.[level]?.model||'')||!EFFORTS.includes(models[level].effort))fail('"models.'+level+'" needs "model" and "effort"');
  for(const name of TURNS)if(typeof commands[name]!=='function')fail('commands.mjs has no '+name+'()');
  if(!text(commands.forget))fail('commands.mjs has no forget');
  if(signIn.volume?typeof commands.cleanAuth!=='string':typeof commands.keepAuth!=='string'||typeof commands.restoreAuth!=='string')fail('commands.mjs does not say which files of the sign-in stay');
  if(Boolean(commands.analysis)!==Boolean(commands.readAnalysis))fail('analysis() and readAnalysis() go together');
  for(const file of ['turn.sh','forget.sh','package.json','package-lock.json'])if(!has(file))fail(file+' is missing');
}

const root=new URL('../tools/agent-sandbox/agents/adapters/',import.meta.url);
const found=[];
for(const entry of readdirSync(root,{withFileTypes:true})){
  if(!entry.isDirectory())continue;
  const id=entry.name,dir=new URL(id+'/',root),file=name=>new URL(name,dir);
  const manifest=JSON.parse(readFileSync(file('adapter.json'),'utf8'));
  const commands=manifest.type==='github'?{}:(await import(file('commands.mjs'))).default;
  checkAdapter(id,manifest,commands,name=>existsSync(file(name)));
  found.push([id,{type:'container',...manifest,...commands,id,dir}]);
}
// Those that everyone has go first. A new agent stays off until you choose it.
found.sort(([a,one],[b,other])=>Number(Boolean(other.default))-Number(Boolean(one.default))||(a<b?-1:1));
const keys=found.map(([,{key}])=>key).filter(Boolean);
if(new Set(keys).size!==keys.length)throw Error('Two adapters have the same key.');

// Those that work here, in a container.
export const adapters=new Map(found.filter(([,adapter])=>adapter.type==='container'));
export const providers=[...adapters.keys()];
// Those that work on GitHub. They have no container, sign-in or turns here.
export const githubAgents=found.filter(([,adapter])=>adapter.type==='github').map(([id])=>id);
const all=new Map(found);
export const agentIds=[...providers,...githubAgents];
export const defaultAgents=agentIds.filter(id=>all.get(id).default);
export const describe=id=>all.get(id);
export const agentName=id=>all.get(id)?.name||id.charAt(0).toUpperCase()+id.slice(1);
// Where the console opens an agent: its own key, or the Containers menu.
export const agentKey=id=>all.get(id)?.key||'Containers → '+agentName(id);
// Folders of a repository that agents read as instructions, or run without asking. Changes
// in them are shown before a push.
export const instructions=new RegExp('(?:^|/)(?:_bmad|'+['.agents/skills',...[...adapters.values()].flatMap(({skills=[]})=>skills)].map(folder=>RegExp.escape(folder)).join('|')+')/');
export const authVolume=id=>process.env[adapters.get(id)?.signIn.volume?.env||'']||'branch-valet-'+id+'-auth';
