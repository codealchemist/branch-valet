// How far a project got with its BMAD plan, read only from its files. BMAD decides what to do
// next. This only says where the project is. See docs/plan-guide.md.
import {execFile} from 'node:child_process';
import {existsSync,realpathSync,lstatSync,readFileSync} from 'node:fs';
import {basename,join,sep} from 'node:path';
import {promisify} from 'node:util';
import {frontmatter} from './bmad-tree.mjs';
import {apart} from './bmad-stories.mjs';
import {clean} from './pr-model.mjs';
import {SHARED_FILE,parseShared} from './settings.mjs';
import {planOf} from './stories.mjs';

const exec=promisify(execFile);
const BYTES=1<<20;
// The documents of each stage, by the file name or by the folder that BMAD gives them.
// Outside the folder of BMAD only names that nothing else uses count.
const IDEA=/(?:^|[-_])(?:brief|prfaq|brainstorm(?:ing)?|research|pitch|charter|forge)(?=[-_.]|$)/i,
  NEEDS=/(?:^|[-_])(?:prd|gdd|srs|brd|requirements|game-design)(?=[-_.]|$)/i,
  DESIGN=/(?:^|[-_])(?:architecture|ux|narrative|solution-design|design-direction)(?=[-_.]|$)/i,
  PLAIN=/^(?:game-|product-)?brief\.md$|^prd\.md$|^gdd\.md$/i;
const OUTPUT=/(?:^|\/)_bmad-output\//;
const CODE=/\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|cs|c|cc|cpp|h|hpp|php|vue|svelte|gd|lua|dart|ex|exs|scala|sh|html|css)$/i;

function documents(paths){
  const found={idea:[],needs:[],design:[]};
  for(const path of paths){
    if(!path.endsWith('.md')||apart(path))continue;
    const name=basename(path),inside=OUTPUT.test(path);
    if(!inside&&!PLAIN.test(name))continue;
    // research-players/notes.md, or prds/2026-01-02/prd.md: the folder can say it too.
    const parts=inside?path.slice(path.search(OUTPUT)).split('/').slice(-3):[name];
    const kind=[[NEEDS,'needs'],[DESIGN,'design'],[IDEA,'idea']];
    for(const part of parts.reverse()){
      const hit=kind.find(([pattern])=>pattern.test(part));
      if(hit){found[hit[1]].push(path);break;}
    }
  }
  return found;
}

const count=(n,one,many)=>n+' '+(n===1?one:many);
// paths and read are the files, as openFiles() in stories.mjs gives them. planning is the
// setting of the project. Returns {installed, version, game, setUp, fresh, planned, stages,
// ready, tree, epics, problems}. Each stage is {key, name, status, detail, path}, where status
// is passed, draft, pending or skipped.
export async function readStages({paths,read},{planning,skipped=[]}={}){
  const has=pattern=>paths.some(path=>pattern.test(path));
  const seven=has(/(?:^|\/)skills\/bmad\/SKILL\.md$/),six=has(/(?:^|\/)skills\/(?:bmad-help|gds-[\w-]+)\/SKILL\.md$/),setUp=has(/^_bmad\//);
  const found=await planOf({paths,read},planning),docs=documents(paths),stories=found.epics.flatMap(epic=>epic.stories);
  const game=has(/(?:^|\/)skills\/gds-[\w-]+\/SKILL\.md$/)||docs.needs.some(path=>/gdd|game-design/i.test(path))||docs.idea.some(path=>/game-brief/i.test(path));
  // What the project was planned with decides, and then what is installed.
  const version=found.plan.tree?7:found.epics.length||docs.needs.some(path=>/planning-artifacts|gdd/i.test(path))?(six||!seven?6:7):seven?7:six?6:0;
  const stage=(key,name,done,detail='',path='')=>({key,name,status:done?'passed':'pending',detail,path});
  // The newest is not known without the history. The last name is the closest, with dates in it.
  const last=async(key,name,list)=>{
    const path=list.toSorted().at(-1);
    if(!path)return stage(key,name,false);
    const [file]=await read([path]),draft=/^(?:draft|in-progress)$/i.test(frontmatter(file?.text).data.status||'');
    return {...stage(key,name,true,path+(draft?' · draft':''),path),...(draft?{status:'draft'}:{})};
  };
  const open=stories.filter(story=>story.state!=='done'),usable=stories.filter(story=>['ready','waiting','progress','review','done'].includes(story.state)),ready=stories.filter(story=>story.state==='ready');
  const root=found.plan.root,own=root?root+'/'+basename(root)+'.md':'';
  const needs=docs.needs.length||!own||!paths.includes(own)?await last('needs','Requirements',docs.needs)
    :{...stage('needs','Requirements',true,own+(found.refined===false?' · draft':''),own),...(found.refined===false?{status:'draft'}:{})};
  const written=stories.length?found.epics.filter(epic=>epic.stories.length):found.epics,epicPath=root?own:found.plan.epics?.[0]||written[0]?.path||'';
  const stages=[
    stage('setup','BMAD',version===7?seven&&setUp:six||setUp,version===7&&seven&&!setUp?'installed, not set up yet':seven||six||setUp?'version '+version+(game&&version===6?', for games':''):'not in this project'),
    await last('idea','Idea',docs.idea),
    needs,
    await last('design','Design',docs.design),
    stage('epics','Epics',found.epics.length&&(stories.length||!found.plan.tree),found.epics.length?count(written.length,'epic','epics')+(stories.length?', '+count(stories.length,'story','stories'):', without stories yet'):'',epicPath),
    stage('stories','Stories',usable.length,stories.length?(ready.length?ready.length+' ready':usable.length?open.length?'none ready':'all done':stories.some(story=>story.state==='check')?'some do not fit together':'none has the detail it needs'):'',(ready[0]||usable[0]||stories[0])?.path)
  ];
  // Work goes on from the last stage that is there. What was left out before it is no gap.
  const at=stages.findLastIndex(item=>['passed','draft'].includes(item.status));
  stages.forEach((item,i)=>{
    // The stories are there, so BMAD itself is no longer needed in this folder.
    if(item.key==='setup'){if(item.status==='pending'&&usable.length)item.status='skipped';}
    else if(item.status==='pending'&&(i<at||item.key==='design'&&skipped.includes('design')))item.status='skipped';
    else if(i<at&&item.status==='draft')item.status='passed';
  });
  // The skill that says what comes next. Game Dev Studio alone does not bring one.
  const helper=has(/(?:^|\/)skills\/bmad-help\/SKILL\.md$/)&&version===6?'bmad-help':seven?'bmad':'';
  const planned=stages.slice(1).some(item=>['passed','draft'].includes(item.status));
  const code=paths.filter(path=>CODE.test(path)&&!apart(path)).length;
  // Files that look like a plan, but that say nothing BranchValet knows.
  const unknown=!planned&&paths.some(path=>OUTPUT.test(path)&&path.endsWith('.md'));
  return {installed:Boolean(seven||six||setUp),seven,setUp,version,helper,game,code,fresh:!planned&&code<5,planned,unknown,stages,ready:ready.length>0,finished:stories.length>0&&!open.length,
    started:usable.length>0,plan:found.plan,epics:found.epics,problems:found.problems};
}
export const nextStage=stages=>stages.find(item=>['pending','draft'].includes(item.status))||null;

// The files of a folder, as openFiles() gives those of GitHub: what Git knows, and what is
// new and not ignored. BMAD's own folders count even when Git ignores them.
export async function folderFiles(root,{run=exec}={}){
  const {stdout}=await run('git',['ls-files','-z','-co','--exclude-standard'],{cwd:root,maxBuffer:64<<20,timeout:20000}),problems=[];
  const paths=new Set(stdout.split('\0').filter(Boolean)),home=realpathSync(root);
  for(const path of ['_bmad/config.toml','.claude/skills/bmad/SKILL.md','.agents/skills/bmad/SKILL.md','.claude/skills/bmad-help/SKILL.md','.agents/skills/bmad-help/SKILL.md'])if(existsSync(join(root,path)))paths.add(path);
  // Never through a link: it could lead out of the project.
  const plain=path=>{try{const file=join(home,path),info=lstatSync(file);return info.isFile()&&realpathSync(file)===file&&file.startsWith(home+sep)&&info.size<=BYTES;}catch{return false;}};
  return {paths:[...paths].filter(path=>existsSync(join(root,path))).sort(),problems,
    async read(list){return list.filter(plain).map(path=>({path,text:readFileSync(join(home,path),'utf8')}));}};
}
// The stages of a folder on this computer, with the settings that the folder has now.
export async function folderStages(root,options={}){
  const files=await folderFiles(root,options),[own]=await files.read([SHARED_FILE]);
  const {planning}=parseShared(own?.text).shared;
  return {...await readStages(files,{planning,...options}),planning};
}

// Open pull requests that bring documents of the plan: [{number, title, url}].
export async function planPulls(repo,{run=exec}={}){
  const {stdout}=await run('gh',['pr','list','--repo',repo,'--state','open','--limit','30','--json','number,title,url,files'],{timeout:20000,maxBuffer:16<<20});
  return JSON.parse(stdout).filter(({files=[]})=>files.some(({path})=>/\.md$|\/tickets\.toml$/.test(path)&&(OUTPUT.test(path)||PLAIN.test(basename(path))||/(?:^|\/)(?:epics?[^/]*|tickets)\/|(?:^|\/)epics?\.md$/i.test(path))&&!apart(path)))
    .map(({number,title,url})=>({number,title:clean(title).replace(/\s+/g,' ').trim(),url}));
}
