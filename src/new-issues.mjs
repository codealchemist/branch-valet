// New issues: connects the view in the Issues console to files, agents and GitHub.
import {execFile,spawn} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {validModel,readModels} from './account-models.mjs';
import {turnModel} from './agent-models.mjs';
import {draftAgent} from './draft-agent.mjs';
import {textPrivacy} from './git-transport.mjs';
import {draftSources,findFiles,inspect} from './draft-sources.mjs';
import {repositoryLabels} from './labels.mjs';
import {settings,usesAgent} from './settings.mjs';
import {statuses} from './status-labels.mjs';
import {createNewIssuesView} from './new-issues-view.mjs';
import {gh} from './pr-github.mjs';
import {interactive} from './pr-runtime.mjs';
import {cancelDrafts} from './resource-scheduler.mjs';

const exec=promisify(execFile);
// Sends the text on stdin, so it never appears in the process list.
export async function createIssue(repo,{title,body,labels}){
  if(labels.length){
    const known=JSON.parse(await gh(['label','list','-R',repo,'--limit','1000','--json','name'])).map(label=>label.name.toLowerCase());
    for(const {name,color,description} of repositoryLabels(settings.labels,statuses.names))
      if(labels.includes(name)&&!known.includes(name.toLowerCase()))await gh(['label','create',name,'-R',repo,'--color',color,'--description',description]);
  }
  const task=exec('gh',['issue','create','-R',repo,'--title='+title,'--body-file','-',...labels.flatMap(name=>['--label',name])],{timeout:45000});
  task.child.stdin.end(body);
  const url=(await task).stdout.trim().split('\n').at(-1),number=Number(/\/issues\/(\d+)$/.exec(url)?.[1]);
  if(!number)throw Error('GitHub did not return the issue number. Check the repository before trying again.');
  return {number,url};
}

// inTerminal(run) hands the terminal to another program and takes it back.
// created() runs after issues were created. announce(text) runs when something
// finished while the view was closed.
export function newIssues({repo,project,paint,inTerminal,created,announce}){
  async function editText(text){
    const dir=await mkdtemp(join(tmpdir(),'branch-valet-')),path=join(dir,'issue.md');
    try{
      await writeFile(path,text,{mode:0o600});
      const editor=process.env.VISUAL||process.env.EDITOR||'vi';
      await inTerminal(()=>interactive('sh',['-c',editor+' "$1"','edit',path]));
      return await readFile(path,'utf8');
    }finally{await rm(dir,{recursive:true,force:true});}
  }
  const agent=draftAgent(repo);
  return createNewIssuesView({repo,sources:draftSources(repo),providers:Object.keys(settings.agentCommands||{}).map(id=>id.replace(/^agent:/,'')).filter(usesAgent),paint,editText,created,announce,
    defaultOllamaModel:()=>turnModel('ollama').model,
    async listOllamaModels(){
      try{
        const {stdout}=await exec('ollama',['list'],{timeout:5000});
        return stdout.trim().split('\n').slice(1).map(line=>line.trim().split(/\s+/)[0]).filter(id=>validModel(id)&&!id.endsWith(':cloud'));
      }catch{
        return (await readModels('ollama')).models.map(item=>item.id);
      }
    },
    files:query=>findFiles(project,query),inspect,
    agent:{...agent,discuss:(...args)=>inTerminal(()=>agent.discuss(...args))},
    issues:async()=>JSON.parse(await gh(['issue','list','-R',repo,'--state','all','--limit','200','--json','number,title,state'])),
    check:textPrivacy({repo}),
    create:issue=>createIssue(repo,issue),
    open:url=>{spawn('gh',['issue','view',url,'--web'],{stdio:'ignore'}).on('error',()=>{});},
    stop:()=>cancelDrafts(process.pid)});
}
