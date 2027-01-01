// New issues, inside the Issues console: type an idea or import a file, and get
// one row per possible issue with its preview below. An agent drafts each issue,
// you accept, edit, discuss or skip it, and only a confirmed submit creates
// anything on GitHub. The text is checked for private data right before that. Drafting continues while the view is closed.
import stringWidth from 'string-width';
import {color,fitWidth as fit,footerRow,loadingFrame,menuButton,menuDivider,wrapButtons} from './dashboard.mjs';
import {markdown,textLines} from './markdown.mjs';
import {adapters} from './agent-adapters.mjs';
import {clean,chosen as local,providerName} from './pr-model.mjs';
import {decided,pendingDecision} from './outbox.mjs';
import {describe} from './privacy.mjs';
import {withoutKeys} from './pr-log.mjs';
import {privacyView} from './privacy-view.mjs';
import {editable,issueBody,parseEdited} from './issue-drafts.mjs';
import {CHANGE_TYPES,typeLabel,typeName} from './change-types.mjs';
import {wheelRows} from './wheel.mjs';

const count=(n,word)=>n+' '+word+(n===1?'':'s');
const pad=(text,cells)=>{const line=fit(text,cells);return line+' '.repeat(Math.max(0,cells-stringWidth(line)));};
const firstLine=text=>text.split('\n')[0];
const VERDICT={create:'ready',unclear:'has questions',split:'split it',duplicate:'duplicate?',done:'already done?'};
const errorText=error=>clean(withoutKeys(String(error.stderr||error.message))).replace(/\s+/g,' ').trim().slice(0,400);

const BACK='Issue list',PARALLEL=2;
const ELSEWHERE='Issues created in Claude Duet or on GitHub are not checked for private data here. Whoever creates one checks its text first.';
// deps: {repo, sources, files(query), inspect(path), agent, issues(), check({texts,cleared}), create({title,body,labels}), created(), editText(text), open(url), stop(), announce(text), paint()}
export function createNewIssuesView({repo,sources,files,inspect,agent,listLocalModels,defaultModel,providers=local,issues,check,create,created=()=>{},editText,open,stop=async()=>{},announce=()=>{},paint=()=>{}}){
  const s={items:[],entries:sources.read(),provider:providers.includes(sources.provider)?sources.provider:providers[0]||local[0],index:0,column:0,scroll:0,mode:'list',reading:false,notice:'',message:'',working:'',running:[],waiting:[],results:[],unread:0,open:false,stopping:false,idea:'',query:'',found:[],pick:0,file:null};
  let page=8,modelReturn='list',modelRequest=0,availableModels=[];
  const selectedModel=provider=>adapters.get(provider)?.localModels?sources.modelFor(provider):undefined;
  async function openModels(){
    modelReturn=s.mode;
    const request=++modelRequest;
    choose('models');
    availableModels=[];
    note('Reading local models…');
    try{
      const models=await listLocalModels(s.provider);
      if(request!==modelRequest||s.mode!=='models')return;
      availableModels=models;
      note(models.length?'':'No local models found.');
    }catch(error){
      if(request===modelRequest&&s.mode==='models')note('Could not list local models · '+errorText(error));
    }
  }

  const save=()=>sources.save();
  const note=text=>{s.notice=text;paint();};
  // An outcome stays until you press a key here, also when the view was closed.
  function report(text,failed=false){
    if(s.stopping)return;
    s.results.push(text);
    s.notice=s.results.join('  |  ');
    if(!s.open){if(failed)s.unread++;announce(text);}
    paint();
  }
  // Items with an issue or a check mark leave the list. A split item shows its parts.
  function rows(){
    return s.items.filter(item=>!item.done&&!item.issues.length).flatMap(item=>{
      const entry=s.entries[item.id]||{};
      if(!entry.parts)return [{id:item.id,item,text:item.text,entry}];
      return entry.parts.map((part,i)=>({id:item.id+'/'+i,item,text:part.text,part:i,entry:part}));
    });
  }
  const current=()=>rows()[s.index];
  const find=id=>rows().find(row=>row.id===id);
  function update(row,fields){
    const entry=row.part===undefined?(s.entries[row.id]??={}):s.entries[row.item.id].parts[row.part];
    Object.assign(entry,fields);
    for(const key of Object.keys(entry))if(entry[key]===undefined)delete entry[key];
    save();
  }
  function reload(){
    const id=current()?.id;
    const {items,problems}=sources.load();
    s.items=items;
    s.index=Math.max(0,rows().findIndex(row=>row.id===id));
    if(problems.length)s.notice=problems.join(' ');
  }
  // A lane is one agent working through one source in order. At most two run.
  const lanes=()=>[...s.running,...s.waiting];
  const pending=id=>lanes().some(lane=>lane.active===id||lane.queue.includes(id));
  // Drafts with private data to decide on, by row. In memory only: they hold the
  // values. After a restart, creating the issue checks it again.
  const held=new Map();
  const holding=({id,entry})=>held.get(id)?.draft===entry.draft&&entry.decision==='accepted'&&!entry.issue;
  const accepted=()=>rows().filter(row=>row.entry.decision==='accepted'&&!row.entry.issue&&!holding(row));

  function fill(){
    while(s.running.length<PARALLEL&&s.waiting.length){
      const lane=s.waiting.shift();
      lane.slot=[1,2].find(slot=>!s.running.some(other=>other.slot===slot));
      s.running.push(lane);
      lane.finished=(lane.file?readFile(lane):draftItems(lane)).finally(()=>{
        s.running=s.running.filter(other=>other!==lane);
        if(!s.stopping)fill();
        if(lane.ready||lane.failed)report(clean(lane.name)+': '+[...(lane.ready?[count(lane.ready,'draft')+' ready']:[]),...(lane.failed?[lane.failed+' failed · '+lane.error]:[])].join(', '));
        paint();
      });
    }
  }
  function add(lane){
    s.waiting.push({model:selectedModel(lane.provider),queue:[],active:null,ready:0,failed:0,error:'',phase:'Starting',controller:new AbortController(),...lane});
    fill();
  }
  const staging=lane=>phase=>{lane.phase=phase;paint();};
  // Items join the lane of their file while it runs, so one agent handles the file.
  function analyze(targets){
    const fresh=targets.filter(row=>!row.entry.issue&&!pending(row.id)),kept=new Set();
    if(!fresh.length)return note('Nothing to analyze.');
    const groups=new Map();
    for(const row of fresh)groups.set(row.item.source.id,[...(groups.get(row.item.source.id)||[]),row]);
    for(const [key,own] of groups){
      const ids=own.map(row=>row.id),{name}=own[0].item.source,lane=lanes().find(lane=>lane.key===key);
      if(lane){lane.queue.push(...ids);if(lane.provider!==s.provider)kept.add(name+' stays with '+providerName(lane.provider)+' until it is done.');}
      else add({key,name,provider:s.provider,queue:ids});
    }
    note(['Analyzing '+count(fresh.length,'item')+'. You can review drafts as they arrive.',...kept].join(' '));
  }
  async function draftItems(lane){
    const stage=staging(lane),session=agent.session(lane.provider,lane.slot,lane.controller.signal,lane.model);
    let known;
    // Items can join while the session closes. They get a new one.
    do{
      while(lane.queue.length){
        const id=lane.active=lane.queue.shift();
        try{
          if(!known)try{
            stage('Reading issues');
            const list=await issues();
            await session.prepare(stage);
            known=list;
          }catch(error){lane.queue=[];throw error;} // It would stop every other item too.
          const row=find(id);
          if(!row)continue;
          const draft=await session.analyze({item:{text:row.text,section:row.item.section,parent:row.part===undefined?undefined:row.item.text},
            others:rows().filter(other=>other.id!==id).map(other=>firstLine(other.text)),issues:known},stage);
          const now=find(id);
          if(now){update(now,{draft:{...draft,provider:lane.provider},decision:undefined,error:undefined});lane.ready++;}
        }catch(error){
          lane.failed++;lane.error=errorText(error);
          const output=[];
          for(const stream of ['stdout','stderr']){
            const value=error[stream]||error.cause?.[stream];
            if(value)output.push(stream+'\n'+clean(withoutKeys(String(value))).slice(-12000));
          }
          const row=find(id);
          if(row&&!s.stopping)update(row,{error:[lane.error,...output].join('\n\n')});
          s.notice='Analysis failed · '+lane.error;
        }finally{lane.active=null;paint();}
      }
      await session.close();
    }while(lane.queue.length);
  }
  async function readFile(lane){
    const {path,label,text}=lane.file,name=providerName(lane.provider);
    try{
      const items=await agent.extract(lane.provider,{name:label,text},staging(lane),lane.controller.signal,lane.model);
      if(!items.length)return report(name+' found no work in '+label+'.');
      sources.addNotes(path,items);reload();
      report('Found '+count(items.length,'possible issue')+' in '+label+'. Skip what you do not want with x, then press A to analyze the rest.');
    }catch(error){report('Reading '+label+' failed · '+errorText(error),true);}
  }
  // Asks twice before replacing a draft you edited or accepted.
  let replacing='';
  function again(row){
    if((row.entry.draft?.edited||row.entry.decision==='accepted')&&replacing!==row.id){
      replacing=row.id;
      return note('This replaces your '+(row.entry.draft.edited?'edited':'accepted')+' draft. Press r again to continue.');
    }
    replacing='';
    analyze([row]);
  }
  function decide(kind){
    const row=current();
    if(!row.entry.draft&&kind==='accepted')return note('Analyze the item with r, or write the issue yourself with e, before accepting it.');
    const same=row.entry.decision===kind;
    update(row,{decision:same?undefined:kind});
    s.notice='';
    if(same)return;
    if(settle(row.item))return;
    const list=rows(),next=list.map((_,i)=>(s.index+1+i)%list.length).find(i=>!list[i].entry.decision&&!list[i].entry.issue);
    if(next===undefined)s.notice=accepted().length?'Every item is decided. Press s to create '+count(accepted().length,'issue')+'.':'Every item is decided.';
    else{s.index=next;s.scroll=0;}
  }
  async function exclusive(label,run){
    if(s.working)return note(s.working+' first.');
    s.working=label;paint();
    try{await run();}
    catch(error){report(label+' failed · '+errorText(error));}
    finally{s.working='';paint();}
  }
  // Saves a changed draft. It needs a new decision.
  function revise(id,draft,message){
    const row=find(id);
    if(!row)return note('The item changed meanwhile. The draft was not saved.');
    update(row,{draft,decision:undefined,error:undefined});
    s.scroll=0;s.notice=message;
  }
  const blank=row=>({verdict:'create',note:'',title:firstLine(row.text).slice(0,80),body:row.text,acceptance:[],questions:[],duplicateOf:null,parts:[]});
  const edit=row=>exclusive('Editing',async()=>{
    const draft=row.entry.draft||blank(row),before=editable(draft),after=await editText(before);
    if(after===before&&row.entry.draft)return note('No changes.');
    revise(row.id,parseEdited(after,draft),'Draft saved. Press a to accept it.');
  });
  const discuss=(row,provider)=>exclusive('Discussion',async()=>{
    const before=row.entry.draft||blank(row);
    const draft=await agent.discuss(provider,{text:row.text},before,selectedModel(provider));
    const changed=['verdict','title','type','body','acceptance','questions','parts'].some(key=>JSON.stringify(draft[key])!==JSON.stringify(before[key]));
    if(!changed)return note('The discussion ended without changes to the draft.');
    revise(row.id,{...draft,provider},'Draft updated from the discussion. Read it, then press a to accept it.');
  });
  function split(row){
    s.entries[row.item.id]={parts:row.entry.draft.parts.map(text=>({text}))};
    save();
    s.notice='Split into '+count(row.entry.draft.parts.length,'item')+'. Press A to analyze them.';
  }
  function unsplit(row){
    if(s.entries[row.item.id].parts.some(part=>part.issue))return note('Some parts already have issues.');
    if(s.entries[row.item.id].parts.some((_,i)=>pending(row.item.id+'/'+i)))return note('Wait for the analysis of its parts.');
    delete s.entries[row.item.id];save();reload();
    s.notice='Joined again as one item.';
  }
  // Records the issue numbers once nothing is left to decide for the item.
  function settle(item){
    const entry=s.entries[item.id],parts=entry?.parts||[entry];
    const numbers=parts.filter(part=>part?.issue).map(part=>part.issue.number);
    if(!numbers.length||parts.some(part=>!part.issue&&part.decision!=='skipped'))return false;
    if(!sources.mark(item,numbers)){s.notice='Created '+numbers.map(n=>'#'+n).join(', ')+', but the item changed in '+item.source.name+'. Add the number there yourself.';return false;}
    reload();
    return true;
  }
  const labelsFor=({route,draft})=>[...(route?['agent:'+route,'status:ready']:[]),...(draft?.type?[typeLabel(draft.type)]:[])];
  const entryType=row=>row?.entry.draft?.type;
  // The type is a label, not text, so the draft stays accepted. Its private data is checked again.
  function setType(id,type){const row=find(id);if(row?.entry.draft)update(row,{draft:{...row.entry.draft,type}});}
  function decidePrivacy(row){
    const {found,store}=held.get(row.id);
    s.privacy={id:row.id,store,view:privacyView(store,{target:'New issue',problems:found.problems,outcome:{
      accept:'Accepting publishes this in the issue.',
      rejected:'Each rejected value is replaced with [removed] in the draft. Nothing is created until you read the draft and accept it again.',
      accepted:'The issue is created now with the accepted values.',
      submit:rejected=>rejected?'Remove '+rejected+' from the draft':'Create the issue on GitHub'
    }})};
  }
  function applyPrivacy(){
    const {id,store}=s.privacy,row=find(id),{draft,found}=held.get(id),{accepted:kept,rejected}=decided(store);
    s.privacy=null;held.delete(id);
    if(row?.entry.draft!==draft)return note('The draft changed meanwhile. Accept it again to check the new text.');
    update(row,{cleared:[...new Set([...(row.entry.cleared||[]),...kept])]});
    if(!rejected.length)return void submit([id]);
    revise(id,parseEdited(found.remove(editable(draft),rejected),draft),'Removed the rejected data. Read the draft, then press a to accept it.');
  }
  const submit=(ids=accepted().map(row=>row.id))=>exclusive('Creating issues',async()=>{
    const targets=ids,made=[],same=[],unsafe=[];
    s.mode='list';s.column=0;
    // Also catches an issue whose creation was interrupted before it was recorded.
    const known=new Map((await issues()).filter(issue=>issue.state==='OPEN').map(issue=>[issue.title.trim().toLowerCase(),issue.number]));
    for(const id of targets){
      const row=find(id),draft=row?.entry.draft;
      if(!draft)continue;
      s.working='Creating issue '+(made.length+same.length+unsafe.length+1)+' of '+targets.length;paint();
      const title=draft.title.trim().toLowerCase();
      if(known.has(title)){
        same.push(id);
        update(row,{decision:undefined,error:'Open issue #'+known.get(title)+' already has this title. Change the title, or skip the item.'});
        continue;
      }
      let issue;
      try{
        // What was checked is what gets created, also if the draft changes meanwhile.
        const post={title:draft.title,body:issueBody(draft)},found=await check({cleared:row.entry.cleared||[],texts:[
          {place:'Issue title',scope:'github:issues',text:post.title},{place:'Issue text',scope:'github:issues',text:post.body}]});
        if(found.items.length){
          held.set(id,{draft,found,store:pendingDecision(found.items,draft.provider||s.provider)});unsafe.push(id);
          continue;
        }
        issue=await create({...post,labels:labelsFor({route:row.entry.route,draft})});
      }
      catch(error){if(made.length)created();throw Error((made.length?'Created '+made.map(n=>'#'+n).join(', ')+', then stopped at "'+draft.title+'": ':'')+errorText(error));}
      known.set(title,issue.number);made.push(issue.number);
      update(row,{issue,error:undefined});
      settle(row.item);
    }
    s.index=Math.min(s.index,Math.max(0,rows().length-1));
    if(unsafe.length)select(row=>row.id===unsafe[0]);
    if(made.length)created();
    const left=s.notice.startsWith('Created ')?' '+s.notice:'';
    report((made.length?'Created '+made.map(n=>'#'+n).join(', ')+'.':'No issues created.')+(same.length?' '+count(same.length,'item')+' held back: same title as an open issue.':'')+
      (unsafe.length?' '+count(unsafe.length,'item')+' held back: private data to decide. Press U.':'')+left);
  });

  function choose(mode){s.mode=mode;s.column=s.scroll=0;s.notice='';}
  const select=test=>{s.index=Math.max(0,rows().findIndex(test));s.scroll=0;};

  // A typed idea. Enter drafts it, Tab only adds it.
  function addIdea(draftIt){
    if(!s.idea.trim())return note('Type the idea first.');
    const id=sources.addIdea(s.idea.trim());
    s.idea='';choose('list');reload();select(row=>row.id===id);
    if(draftIt)analyze([current()]);
    else s.notice='Added. Press r to let '+providerName(s.provider)+' analyze it, or e to write it yourself.';
  }
  function search(query){s.query=query;s.pick=0;s.scroll=0;s.found=files(query);}
  function pickFile(){
    const file=s.found[s.pick];
    if(!file)return note('No text file matches. Type part of its name, or a path that starts with / or ~.');
    if(file.dir)return search(file.label);
    try{
      const known=sources.idOf(file.path);
      if(lanes().some(lane=>lane.key===known&&lane.file))return note(file.label+' is already being read.');
      if(rows().some(row=>row.item.source.id===known)){
        choose('list');reload();
        select(row=>row.item.source.id===known);
        return note(file.label+' is already in the list. To read it again from scratch, press X first.');
      }
      s.file={...file,...inspect(file.path)};
    }catch(error){return note(file.label+' · '+errorText(error));}
    if(!s.file.open)return extract();
    choose('how');s.column=s.file.list?0:1;
  }
  function addList(){
    const {path,label,open}=s.file,id=sources.addList(path);
    choose('list');reload();select(row=>row.item.source.id===id);
    s.notice='Added '+count(open,'item')+' from '+label+'. Press A to analyze them all, or r for one.';
  }
  function extract(){
    const {path,label,text}=s.file;
    choose('list');
    add({key:sources.idOf(path),name:label,provider:s.provider,file:{path,label,text}});
    note(providerName(s.provider)+' is looking for issues in '+label+'.');
  }
  // Takes a source and its drafts off the list. Files are not touched.
  let removing='';
  function removeSource({source}){
    const own=rows().filter(row=>row.item.source.id===source.id);
    if(own.some(row=>pending(row.id)))return note('Wait for the analysis of its items.');
    if(removing!==source.id){
      removing=source.id;
      return note('This removes '+(source.kind==='idea'?'this idea':count(own.length,'item')+' of '+source.name)+' and '+(own.length===1?'its draft':'their drafts')+' from the list. '+(source.kind==='idea'?'':'The file stays. ')+'Press X again to continue.');
    }
    removing='';
    sources.remove(source.id);reload();
    s.notice='Removed.';
  }
  function buttons(){
    const back={shortcut:'Esc',label:'Back',action:()=>choose('list')};
    const modelButton=adapters.get(s.provider)?.localModels?[{shortcut:'m',label:'Model · '+(sources.modelFor(s.provider)||defaultModel(s.provider)),action:openModels}]:[];
    if(s.mode==='models')return [undefined,...availableModels].map((model,index)=>({
      shortcut:index<10?String(index):'',label:(model||'Default · '+defaultModel(s.provider))+(model===sources.modelFor(s.provider)?' · selected':''),
      action:()=>{sources.setModel(s.provider,model);choose(modelReturn);}
    })).concat({...back,action:()=>choose(modelReturn)});
    if(s.mode==='idea')return [{shortcut:'\r',key:'Enter',label:'Draft with '+providerName(s.provider),action:()=>addIdea(true)},{shortcut:'p',label:'Choose agent · '+providerName(s.provider),action:()=>choose('agent')},...modelButton,{shortcut:'\t',key:'Tab',label:'Only add',action:()=>addIdea(false)},back];
    if(s.mode==='agent')return providers.map((id,i)=>({shortcut:String(i+1),label:providerName(id)+(id===s.provider?' · selected':''),action:()=>{sources.setProvider(id);s.provider=id;choose('list');}})).concat(back);
    if(s.mode==='file')return [{shortcut:'\r',key:'Enter',label:'Import',action:pickFile},{shortcut:'\t',key:'Tab',label:'Complete',action:()=>{const file=s.found[s.pick];if(file)search(file.label);}},back];
    if(s.mode==='how')return [{shortcut:'1',label:'One issue per bullet · '+s.file.open,action:addList},{shortcut:'2',label:'Let '+providerName(s.provider)+' find the issues',action:()=>extract()},{...back,action:()=>choose('file')}];
    const row=current();
    if(s.mode==='confirm')return [{shortcut:'y',explicit:true,label:'Create '+count(accepted().length,'issue')+' on GitHub',action:()=>void submit()},back];
    if(s.mode==='route')return [['','No labels'],...providers.map(id=>[id,providerName(id)+', ready to start'])].map(([route,label],i)=>
      ({shortcut:String(i+1),label,action:()=>{update(row,{route:route||undefined});choose('list');}})).concat(back);
    if(s.mode==='type')return CHANGE_TYPES.map((type,i)=>({shortcut:String(i+1),label:typeName(type),active:entryType(row)===type,action:()=>{setType(row.id,type);choose('list');}})).concat(back);
    if(s.mode==='discuss')return providers.map((name,i)=>({shortcut:String(i+1),label:providerName(name),action:()=>{choose('list');if(s.running.length>=PARALLEL)return note('Two agents are drafting already. Discuss when one of them is done.');void discuss(row,name);}})).concat(back);
    const add=[{shortcut:'n',label:'Write one',action:()=>choose('idea')},{shortcut:'i',label:'Import from a file',action:()=>{choose('file');search('');}}];
    const which={shortcut:'p',label:'Choose agent · '+providerName(s.provider),action:()=>choose('agent')};
    const quit={shortcut:'Esc',label:BACK,action:()=>{s.open=false;return 'close';}};
    if(!row)return [...add,which,...modelButton,quit];
    const discard={shortcut:'X',label:'Remove '+(row.item.source.kind==='idea'?'idea':row.item.source.name),action:()=>removeSource(row.item)};
    const {entry}=row,todo=rows().filter(other=>!other.entry.draft&&!other.entry.decision&&!other.entry.issue&&!pending(other.id));
    if(entry.issue)return [{shortcut:'o',label:'Open on GitHub',action:()=>open(entry.issue.url)},...add,...modelButton,quit];
    const busy=pending(row.id);
    return [
      ...(holding(row)?[{shortcut:'U',label:'Review private data',action:()=>decidePrivacy(row)}]:[]),
      ...(todo.length?[{shortcut:'A',label:'Analyze all · '+todo.length,action:()=>analyze(todo)}]:[]),
      ...(busy?[]:[
        {shortcut:'r',label:entry.draft?'Analyze again':'Analyze',action:()=>again(row)},
        ...(entry.draft?[{shortcut:'a',label:entry.decision==='accepted'?'Clear accept':'Accept',action:()=>decide('accepted')}]:[]),
        {shortcut:'x',label:entry.decision==='skipped'?'Clear skip':'Skip',action:()=>decide('skipped')},
        {shortcut:'e',label:entry.draft?'Edit':'Write it myself',action:()=>void edit(row)},
        {shortcut:'D',label:'Discuss',action:()=>choose('discuss')},
        ...(entry.draft?.parts?.length>1&&row.part===undefined?[{shortcut:'S',label:'Split in '+entry.draft.parts.length,action:()=>split(row)}]:[]),
        ...(row.part!==undefined?[{shortcut:'J',label:'Undo split',action:()=>unsplit(row)}]:[]),
        ...(entry.draft?[{shortcut:'T',label:'Type: '+(entry.draft.type?typeName(entry.draft.type):'none'),action:()=>choose('type')},{shortcut:'l',label:'Labels',action:()=>choose('route')}]:[])
      ]),
      ...(accepted().length?[{shortcut:'s',label:'Create '+count(accepted().length,'issue'),action:()=>choose('confirm')}]:[]),
      {shortcut:'\t',key:'Tab',label:s.reading?'Choose item':'Read',action:()=>{s.reading=!s.reading;}},
      ...add,which,...modelButton,discard,quit
    ];
  }
  // Text input for the idea and the file search. Returns true when it used the key.
  function typing(k){
    const idea=s.mode==='idea',value=idea?s.idea:s.query,set=next=>{s.notice='';idea?s.idea=next.slice(0,4000):search(next.slice(0,1000));};
    if(k==='\x7f'||k==='\b')set([...value].slice(0,-1).join(''));
    else if(k==='\x15')set('');
    else if(k==='\x17')set(value.replace(/\S+\s*$/,''));
    else if(!idea&&/^\x1b\[[AB]$/.test(k))s.pick=Math.max(0,Math.min(s.found.length-1,s.pick+(k.endsWith('A')?-1:1)));
    else if(['\r','\t','\x1b'].includes(k))return false;
    else if(!k.startsWith('\x1b')){
      const text=clean(k.replaceAll('\r\n','\n').replaceAll('\r','\n'));
      set(value+(idea?text:text.replaceAll('\n',' ')));
    }
    return true;
  }

  function stateOf({id,entry}){
    if(entry.issue)return ['✓ #'+entry.issue.number,'32'];
    if(s.running.some(lane=>lane.active===id))return [loadingFrame()+' analyzing','33'];
    if(pending(id))return ['… queued','33'];
    if(holding({id,entry}))return ['! privacy [U]','31'];
    if(entry.decision==='accepted')return ['✓ accepted','32'];
    if(entry.decision==='skipped')return ['– skipped','90'];
    if(entry.error)return ['! problem','31'];
    return entry.draft?['○ decide','']:['○ analyze','90'];
  }
  function detailLines(cells){
    const out=[],head=text=>out.push(color(text,'1;36'));
    if(s.mode==='confirm'){
      head('These issues will be created in '+repo);
      for(const {entry} of accepted()){
        out.push('',...textLines(entry.draft.title,cells).map(line=>color(line,'1')),color(labelsFor(entry).join(' · ')||'No labels','90'));
        if(!entry.draft.type)out.push(color('No type of change. The changelog needs one: Esc, then T.','33'));
        if(entry.draft.questions.length)out.push(color(count(entry.draft.questions.length,'open question')+' not included in the issue','33'));
        if(['duplicate','done'].includes(entry.draft.verdict))out.push(color('The agent marked this as '+VERDICT[entry.draft.verdict],'33'));
      }
      out.push('',...textLines('Each text is checked for private data first. If it finds any, that issue waits for your decision. '+ELSEWHERE,cells));
      if(accepted().some(row=>row.entry.route))out.push('',...textLines('With Auto Send on, issues with status:ready start on the next poll.',cells));
      return out;
    }
    if(s.mode==='idea'){
      head('What should be done?');
      out.push('',...textLines(s.idea+'▌',cells),'',...textLines('A rough idea is enough. The agent reads the code and drafts the title, description and acceptance criteria. You can paste several lines.',cells).map(line=>color(line,'90')));
      return out;
    }
    if(s.mode==='file'){
      head('Import from a file');
      out.push(...textLines('Name or path: '+s.query+'▌',cells),'');
      if(!s.found.length)out.push(...textLines(s.query?'No text file matches.':'No text files in this project. Type a path that starts with / or ~.',cells));
      const size=Math.max(3,page-5),first=Math.max(0,Math.min(s.pick-Math.floor(size/2),s.found.length-size));
      s.found.slice(first,first+size).forEach((file,i)=>out.push(first+i===s.pick?color(pad('> '+clean(file.label),cells),'30;103'):'  '+clean(file.label)));
      return out;
    }
    if(s.mode==='how'){
      head(s.file.label+' has '+count(s.file.open,'open bullet'));
      out.push('',...textLines('1  One issue per bullet. The list stays linked to the file: new bullets show up here, and each bullet gets its issue number, such as (#12), once the issue exists.',cells),
        '',...textLines('2  '+providerName(s.provider)+' reads the whole file and lists the issues it finds. Best for notes. The file is never changed.',cells),
        '',color('Suggested: '+(s.file.list?'1':'2'),'32'));
      return out;
    }
    const row=current();
    if(!row)return ['No new issues yet.','',...textLines('n  Write one: type a rough idea and let an agent draft the issue, or write it yourself.',cells),...textLines('i  Import from a file: a todo list, meeting notes or any other text. Each possible issue becomes a row here.',cells),'',...textLines('Nothing is created on GitHub until you confirm it. Each text is checked for private data first.',cells),'',...textLines(ELSEWHERE,cells).map(line=>color(line,'90'))];
    const {entry,text}=row,{draft}=entry;
    if(entry.error)out.push(...textLines(entry.error,cells).map(line=>color(line,'31')),'');
    if(holding(row)){
      out.push(...textLines('Private data found. The issue was not created. Press U to decide.',cells).map(line=>color(line,'31')),
        ...held.get(row.id).found.items.flatMap(item=>textLines('• '+describe(item),cells)),'');
    }
    const lane=s.running.find(lane=>lane.active===row.id);
    if(lane)out.push(color(loadingFrame()+' '+providerName(lane.provider)+' · '+lane.phase,'33'),'');
    if(draft){
      if(draft.note)out.push(...textLines((draft.provider?providerName(draft.provider)+' · ':'')+VERDICT[draft.verdict]+' · '+draft.note,cells).map(line=>color(line,draft.verdict==='create'?'32':'33')));
      if(draft.duplicateOf)out.push(color('Possible duplicate of #'+draft.duplicateOf,'33'));
      if(draft.questions.length){
        out.push('');head('Open questions · press D to answer them with the agent');
        for(const question of draft.questions)out.push(...textLines('• '+question,cells));
      }
      if(draft.parts.length>1){
        out.push('');head('Suggested split · press S to use it');
        draft.parts.forEach((part,i)=>out.push(...textLines((i+1)+'. '+part,cells)));
      }
      out.push('');head('Issue preview'+(draft.edited?' · edited by you':'')+labelsFor(entry).map(name=>' · '+name).join('')+(draft.type?'':' · no type yet, press T'));
      out.push(...textLines(draft.title,cells).map(line=>color(line,'1')),'',...markdown(issueBody(draft)||'(no description)',cells),'');
    }
    head((row.item.source.kind==='idea'?'Your idea':'From '+clean(row.item.source.name))+(row.item.section?' · '+clean(row.item.section):''));
    out.push(...markdown(text,cells));
    return out;
  }
  function footer(cells){
    const items=buttons();
    s.column=Math.min(s.column,items.length-1);
    const rendered=items.map((item,i)=>menuButton({shortcut:item.key||item.shortcut,label:item.label},i===s.column));
    const list=rows(),drafts=list.filter(row=>row.entry.draft&&!row.entry.decision&&!row.entry.issue).length;
    const hint=s.mode==='confirm'?'y create · ↑↓ scroll · Esc back':s.mode==='idea'?'Ctrl+U clear · Ctrl+W delete word · Esc back':s.mode==='file'?'Type to search, or type or drop a path · ↑↓ file · Esc back':s.reading?'↑↓ scroll   Space/PgDn PgUp page   Home/End   Esc choose item':
      s.mode!=='list'?'←→ move   Enter select   Esc back':'↑↓ item   Tab read   ←→ move   Enter select   PgUp/PgDn preview';
    const progress=s.working?loadingFrame()+' '+s.working+'…':s.running.length?loadingFrame()+' '+s.running.map(lane=>providerName(lane.provider)+' · '+clean(lane.name)+' · '+lane.phase+(lane.queue.length?' · '+lane.queue.length+' queued':'')).join('  |  ')+(s.waiting.length?'  |  '+s.waiting.length+' more waiting':''):'';
    const status=[progress,s.notice||(progress?'':accepted().length+' accepted · '+drafts+' to decide · '+list.filter(row=>!row.entry.draft&&!row.entry.decision&&!row.entry.issue).length+' to analyze')].filter(Boolean);
    const path=['New issues',...({models:[providerName(s.provider)+' model'],confirm:['Create'],route:['Labels'],type:['Type of change'],discuss:['Discuss with'],idea:['Write one'],file:['Import from a file'],how:['Import from a file']}[s.mode]||[])];
    return [menuDivider(cells,path),...wrapButtons(rendered,cells,stringWidth),hint,...status].map((line,i,lines)=>footerRow(fit(line,cells),cells,i===lines.length-1));
  }

  const api={
    s,rows,note,
    // Rereads linked files each time the view opens.
    opened(){
      s.open=true;s.unread=0;s.reading=false;s.notice='';if(!s.working)s.mode='list';
      reload();
      s.notice=[...s.results,s.notice].filter(Boolean).join('  |  ');
    },
    // The providers that are drafting now or next.
    providers:()=>[...new Set(lanes().map(lane=>lane.provider))],
    creating:()=>s.working.startsWith('Creating'),
    // What the issue list shows on its New issues button.
    summary(){
      const open=rows().filter(row=>!row.entry.issue&&!pending(row.id)),undecided=open.filter(row=>!row.entry.decision),privacy=open.filter(holding).length;
      const failed=undecided.filter(row=>row.entry.error).length+s.unread;
      const decide=undecided.filter(row=>row.entry.draft&&!row.entry.error).length,todo=undecided.filter(row=>!row.entry.draft&&!row.entry.error).length;
      return [...(api.creating()?['creating']:lanes().length?['drafting']:[]),
        ...[[failed,'failed'],[privacy,'privacy'],[decide,'to decide'],[accepted().length,'to create'],[todo,'to draft']].filter(([n])=>n).map(([n,word])=>n+' '+word)].join(' · ');
    },
    async halt(){
      s.stopping=true;s.waiting=[];
      for(const lane of s.running){lane.queue=[];lane.controller.abort();}
      const finished=Promise.all(s.running.map(lane=>lane.finished)).then(()=>true);
      // Repeated, because an agent may be starting at this moment.
      do await stop().catch(()=>{});
      while(!await Promise.race([finished,new Promise(resolve=>setTimeout(resolve,500))]));
    },
    running:()=>Boolean(lanes().length||s.working),
    render(cells,height){
      cells=Math.max(20,cells);height=Math.max(8,height);
      if(s.privacy)return s.privacy.view.render(cells,height);
      const list=rows();
      s.index=Math.max(0,Math.min(s.index,list.length-1));
      const linked=s.items.filter(item=>item.source.kind==='list').filter(item=>item.issues.length).length,done=s.items.filter(item=>item.done&&!item.issues.length).length;
      const out=[color(fit(['New issues  '+repo,count(list.length,'item'),...(linked?[linked+' in the file already have issues']:[]),...(done?[done+' checked off']:[])].join('  |  '),cells),'1;36')];
      const bottom=footer(cells),space=height-1-bottom.length;
      const size=['confirm','idea','file','how'].includes(s.mode)?0:Math.min(list.length,Math.max(1,Math.floor((space-3)/3)));
      if(size){
        const agentCells=cells>=70?16:0,textCells=cells-2-14-agentCells;
        const cols=(state,agentText,text)=>pad(state,14)+(agentCells?pad(agentText,agentCells):'')+pad(text,textCells);
        out.push(color('─'.repeat(cells),'90'),color(fit('  '+cols('STATUS','AGENT SAYS','ISSUE'),cells),'1;36'));
        const first=Math.max(0,Math.min(s.index-Math.floor(size/2),list.length-size));
        list.slice(first,first+size).forEach((row,i)=>{
          const active=first+i===s.index,[state,tone]=stateOf(row),{draft}=row.entry;
          const line=pad((active?'> ':'  ')+cols(state,draft?VERDICT[draft.verdict]:'—',(row.part===undefined?'':'└ ')+(draft?.title||clean(firstLine(row.text)))),cells);
          out.push(active?color(line,s.reading?'1;36':'30;103'):tone?color(line,tone):line);
        });
      }
      const details=detailLines(cells-2),room=Math.max(0,height-out.length-1-bottom.length);
      page=Math.max(1,room-1);
      s.scroll=Math.max(0,Math.min(s.scroll,details.length-room));
      s.paneTop=out.length;
      const position=details.length>room?' '+(s.scroll+1)+'–'+Math.min(details.length,s.scroll+room)+' of '+details.length+' ':'';
      out.push(color(fit(('─'+position).padEnd(cells,'─'),cells),s.reading?'30;103':'90'));
      out.push(...details.slice(s.scroll,s.scroll+room).map(line=>fit('  '+line,cells)));
      while(out.length<height-bottom.length)out.push('');
      return [...out,...bottom].slice(0,height).join('\n');
    },
    // Moves along the list or the found files when the pointer is on them, else scrolls the text.
    wheel(lines,row){
      if(s.privacy)return s.privacy.view.wheel(lines);
      if(s.mode==='file')s.pick=Math.max(0,Math.min(s.found.length-1,s.pick+wheelRows(lines)));
      else if(s.mode==='list'&&row<=s.paneTop){s.index=Math.max(0,Math.min(rows().length-1,s.index+wheelRows(lines)));s.scroll=0;s.notice='';}
      else s.scroll=Math.max(0,s.scroll+lines);
    },
    key(k){
      if(/^(?:\x1b\[[AB]){2,}$/.test(k)){for(const arrow of k.match(/\x1b\[[AB]/g))api.key(arrow);return;}
      if(s.privacy){
        const result=s.privacy.view.key(k);
        if(result==='saved')applyPrivacy();
        else if(result)s.privacy=null;
        return;
      }
      if(s.mode==='idea'||s.mode==='file')if(typing(k))return;
      if(k==='q')k='\x1b';
      if(k!=='\x1b')s.results=[];
      if(k!=='X')removing='';
      if(k!=='r'&&k!=='\r')replacing='';
      const scroll=s.reading||s.mode==='confirm';
      if(k==='\x1b[5~'||k==='\x1b[6~'||k===' '){s.scroll=Math.max(0,s.scroll+(k==='\x1b[5~'?-page:page));return;}
      if(k==='\x1b[H'||k==='\x1b[F'){s.scroll=k==='\x1b[H'?0:Infinity;return;}
      if(k==='\x1b'&&s.mode==='list'&&s.reading){s.reading=false;return;}
      if(['\x1b[A','k','\x1b[B','j'].includes(k)){
        const step=k==='\x1b[A'||k==='k'?-1:1;
        if(scroll)s.scroll=Math.max(0,s.scroll+step);
        else if(s.mode==='list'){s.index=Math.max(0,Math.min(rows().length-1,s.index+step));s.scroll=0;s.notice='';}
        return;
      }
      const items=buttons();
      if(k==='\x1b[D'||k==='\x1b[C'){s.column=(s.column+(k==='\x1b[D'?items.length-1:1))%items.length;return;}
      const item=k==='\r'?items[s.column]:items.find(x=>x.shortcut===k||(k==='\x1b'&&x.shortcut==='Esc'));
      if(!item){if(k==='a'&&s.mode==='list'&&current()&&!current().entry.draft&&!pending(current().id))decide('accepted');return;}
      // Creating issues needs its own key, never Enter or key repeat.
      if(k==='\r'&&item.explicit){s.notice='Press y to confirm.';return;}
      if(s.working&&item.shortcut!=='Esc'&&item.shortcut!=='\t')return note(s.working+' is in progress.');
      return item.action();
    }
  };
  reload();
  return api;
}
