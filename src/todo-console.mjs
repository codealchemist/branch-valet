// Todo console: one row per todo item, with the issue preview below. An agent
// drafts each issue, you accept, edit, discuss or skip it, and only a confirmed
// submit creates anything on GitHub.
import stringWidth from 'string-width';
import {color,fitWidth as fit,footerRow,loadingFrame,menuButton,menuDivider,wrapButtons} from './dashboard.mjs';
import {markdown,textLines} from './markdown.mjs';
import {clean,local,providerName} from './pr-model.mjs';
import {editable,issueBody,parseEdited} from './todo.mjs';

const count=(n,word)=>n+' '+word+(n===1?'':'s');
const pad=(text,cells)=>{const line=fit(text,cells);return line+' '.repeat(Math.max(0,cells-stringWidth(line)));};
const firstLine=text=>text.split('\n')[0];
const VERDICT={create:'ready',unclear:'has questions',split:'split it',duplicate:'duplicate?',done:'already done?'};
const errorText=error=>clean(error.stderr||error.message).replace(/\s+/g,' ').trim().slice(0,400);

// deps: {repo, load(): items, mark(id,numbers), store, agent, issues(), create({title,body,labels}), editText(text), open(url), stop(provider), paint()}
export function createTodoConsole({repo,load,mark,store,agent,issues,create,editText,open,stop=async()=>{},paint=()=>{}}){
  const s={items:[],entries:store.read(),provider:'claude',index:0,column:0,scroll:0,mode:'list',reading:false,notice:'',message:'',working:'',queue:[],active:null,stopping:false};
  let page=8;

  const save=()=>store.save(s.entries);
  const note=text=>{s.notice=text;paint();};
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
    s.items=load();
    s.index=Math.max(0,rows().findIndex(row=>row.id===id));
  }
  const pending=id=>s.active?.id===id||s.queue.some(job=>job.id===id);
  const accepted=()=>rows().filter(row=>row.entry.decision==='accepted'&&!row.entry.issue);

  // One item at a time. The code copy and the issue list are refreshed per batch.
  async function analyze(targets){
    const ids=targets.filter(row=>!row.entry.issue&&!pending(row.id)).map(row=>({id:row.id,provider:s.provider}));
    if(!ids.length)return note('Nothing to analyze.');
    s.queue.push(...ids);
    note('Analyzing '+count(ids.length,'item')+' with '+providerName(s.provider)+'. You can review drafts as they arrive.');
    if(s.active)return;
    const prepared=new Set();
    let known,failed=0;
    while(s.queue.length){
      const job=s.queue.shift();
      s.active={...job,phase:'Starting'};
      const stage=phase=>{if(s.active)s.active.phase=phase;paint();};
      try{
        if(!prepared.has(job.provider)){
          try{
            stage('Reading issues');
            known??=await issues();
            await agent.prepare(job.provider,stage);
          }catch(error){
            // The same problem would stop every remaining item.
            s.queue=s.queue.filter(other=>other.provider!==job.provider);
            throw error;
          }
          prepared.add(job.provider);
        }
        const row=find(job.id);
        if(!row)continue;
        const draft=await agent.analyze(job.provider,{item:{text:row.text,section:row.item.section,parent:row.part===undefined?undefined:row.item.text},
          others:rows().filter(other=>other.id!==job.id).map(other=>firstLine(other.text)),issues:known},stage);
        const now=find(job.id);
        if(now)update(now,{draft:{...draft,provider:job.provider},decision:undefined,error:undefined});
      }catch(error){
        failed++;
        const row=find(job.id);
        if(row&&!s.stopping)update(row,{error:errorText(error)});
        s.notice='Analysis failed · '+errorText(error);
      }finally{s.active=null;paint();}
    }
    if(!failed)note('Analysis finished. Accept, edit, discuss or skip each draft, then press s.');
  }
  // Asks twice before replacing a draft you edited or accepted.
  let replacing='';
  function again(row){
    if((row.entry.draft?.edited||row.entry.decision==='accepted')&&replacing!==row.id){
      replacing=row.id;
      return note('This replaces your '+(row.entry.draft.edited?'edited':'accepted')+' draft. Press r again to continue.');
    }
    replacing='';
    void analyze([row]);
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
    catch(error){s.notice=label+' failed · '+errorText(error);}
    finally{s.working='';paint();}
  }
  // Saves a changed draft. It needs a new decision.
  function revise(id,draft,message){
    const row=find(id);
    if(!row)return note('The todo item changed meanwhile. The draft was not saved.');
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
    const draft=await agent.discuss(provider,{text:row.text},before);
    const changed=['verdict','title','body','acceptance','questions','parts'].some(key=>JSON.stringify(draft[key])!==JSON.stringify(before[key]));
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
  // Writes the issue numbers to todo.md once nothing is left to decide for the item.
  function settle(item){
    const entry=s.entries[item.id],parts=entry?.parts||[entry];
    const numbers=parts.filter(part=>part?.issue).map(part=>part.issue.number);
    if(!numbers.length||parts.some(part=>!part.issue&&part.decision!=='skipped'))return false;
    if(!mark(item.id,numbers)){s.notice='Created '+numbers.map(n=>'#'+n).join(', ')+', but the item changed in todo.md. Add the number there yourself.';return false;}
    reload();
    return true;
  }
  const labelsFor=route=>route?['agent:'+route,'status:ready']:[];
  const submit=()=>exclusive('Creating issues',async()=>{
    const targets=accepted().map(row=>row.id),made=[],held=[];
    s.mode='list';s.column=0;
    // Also catches an issue whose creation was interrupted before it was recorded.
    const known=new Map((await issues()).filter(issue=>issue.state==='OPEN').map(issue=>[issue.title.trim().toLowerCase(),issue.number]));
    for(const id of targets){
      const row=find(id),draft=row?.entry.draft;
      if(!draft)continue;
      s.working='Creating issue '+(made.length+held.length+1)+' of '+targets.length;paint();
      const title=draft.title.trim().toLowerCase();
      if(known.has(title)){
        held.push(id);
        update(row,{decision:undefined,error:'Open issue #'+known.get(title)+' already has this title. Change the title, or skip the item.'});
        continue;
      }
      let issue;
      try{issue=await create({title:draft.title,body:issueBody(draft),labels:labelsFor(row.entry.route)});}
      catch(error){throw Error((made.length?'Created '+made.map(n=>'#'+n).join(', ')+', then stopped at "'+draft.title+'": ':'')+errorText(error));}
      known.set(title,issue.number);made.push(issue.number);
      update(row,{issue,error:undefined});
      settle(row.item);
    }
    s.index=Math.min(s.index,Math.max(0,rows().length-1));
    const left=s.notice.startsWith('Created ')?' '+s.notice:'';
    s.notice=(made.length?'Created '+made.map(n=>'#'+n).join(', ')+'.':'No issues created.')+(held.length?' '+count(held.length,'item')+' held back: same title as an open issue.':'')+left;
  });

  function choose(mode){s.mode=mode;s.column=0;s.notice='';}
  function buttons(){
    const back={shortcut:'Esc',label:'Back',action:()=>choose('list')};
    const row=current();
    if(s.mode==='confirm')return [{shortcut:'y',explicit:true,label:'Create '+count(accepted().length,'issue')+' on GitHub',action:()=>void submit()},back];
    if(s.mode==='route')return [['','No labels'],['claude','Claude, ready to start'],['codex','Codex, ready to start']].map(([route,label],i)=>
      ({shortcut:String(i+1),label,action:()=>{update(row,{route:route||undefined});choose('list');}})).concat(back);
    if(s.mode==='discuss')return local.map((name,i)=>({shortcut:String(i+1),label:providerName(name),action:()=>{choose('list');void discuss(row,name);}})).concat(back);
    const quit={shortcut:'q',label:'Quit',action:leave};
    const refresh={shortcut:'g',label:'Reload',action:()=>{reload();s.notice='Reloaded todo.md.';}};
    if(!row)return [refresh,quit];
    const {entry}=row,todo=rows().filter(other=>!other.entry.draft&&!other.entry.decision&&!other.entry.issue&&!pending(other.id));
    if(entry.issue)return [{shortcut:'o',label:'Open on GitHub',action:()=>open(entry.issue.url)},refresh,quit];
    const busy=pending(row.id);
    return [
      ...(todo.length?[{shortcut:'A',label:'Analyze all · '+todo.length,action:()=>void analyze(todo)}]:[]),
      ...(busy?[]:[
        {shortcut:'r',label:entry.draft?'Analyze again':'Analyze',action:()=>again(row)},
        ...(entry.draft?[{shortcut:'a',label:entry.decision==='accepted'?'Clear accept':'Accept',action:()=>decide('accepted')}]:[]),
        {shortcut:'x',label:entry.decision==='skipped'?'Clear skip':'Skip',action:()=>decide('skipped')},
        {shortcut:'e',label:entry.draft?'Edit':'Write it myself',action:()=>void edit(row)},
        {shortcut:'D',label:'Discuss',action:()=>choose('discuss')},
        ...(entry.draft?.parts?.length>1&&row.part===undefined?[{shortcut:'S',label:'Split in '+entry.draft.parts.length,action:()=>split(row)}]:[]),
        ...(row.part!==undefined?[{shortcut:'J',label:'Undo split',action:()=>unsplit(row)}]:[]),
        ...(entry.draft?[{shortcut:'l',label:'Labels',action:()=>choose('route')}]:[])
      ]),
      ...(accepted().length?[{shortcut:'s',label:'Create '+count(accepted().length,'issue'),action:()=>choose('confirm')}]:[]),
      {shortcut:'\t',key:'Tab',label:s.reading?'Choose item':'Read',action:()=>{s.reading=!s.reading;}},
      {shortcut:'p',label:'Agent: '+providerName(s.provider),action:()=>{s.provider=local[(local.indexOf(s.provider)+1)%local.length];}},
      refresh,quit
    ];
  }
  let leaving=false;
  function leave(){
    if(s.working)return note(s.working+' first.');
    if(!s.active)return 'quit';
    if(!leaving){leaving=true;return note('An analysis is running. Press q again to stop it and quit. Finished drafts are saved.');}
    s.stopping=true;s.queue=[];
    const {provider}=s.active;
    Promise.resolve().then(()=>stop(provider)).catch(()=>{}).finally(()=>api.onQuit?.());
    return note('Stopping the analysis…');
  }

  function stateOf({id,entry}){
    if(entry.issue)return ['✓ #'+entry.issue.number,'32'];
    if(s.active?.id===id)return [loadingFrame()+' analyzing','33'];
    if(pending(id))return ['… queued','33'];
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
        out.push('',...textLines(entry.draft.title,cells).map(line=>color(line,'1')),color(entry.route?labelsFor(entry.route).join(' · '):'No labels','90'));
        if(entry.draft.questions.length)out.push(color(count(entry.draft.questions.length,'open question')+' not included in the issue','33'));
        if(['duplicate','done'].includes(entry.draft.verdict))out.push(color('The agent marked this as '+VERDICT[entry.draft.verdict],'33'));
      }
      if(accepted().some(row=>row.entry.route))out.push('',...textLines('With Auto Send on, issues with status:ready start on the next poll.',cells));
      return out;
    }
    const row=current();
    if(!row)return ['Nothing left to turn into issues.','',...textLines('Add bullets to todo.md and press g to reload.',cells)];
    const {entry,text}=row,{draft}=entry;
    if(entry.error)out.push(...textLines(entry.error,cells).map(line=>color(line,'31')),'');
    if(s.active?.id===row.id)out.push(color(loadingFrame()+' '+providerName(s.active.provider)+' · '+s.active.phase,'33'),'');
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
      out.push('');head('Issue preview'+(draft.edited?' · edited by you':'')+(entry.route?' · '+labelsFor(entry.route).join(' · '):''));
      out.push(...textLines(draft.title,cells).map(line=>color(line,'1')),'',...markdown(issueBody(draft)||'(no description)',cells),'');
    }
    head('Your todo'+(row.item.section?' · '+clean(row.item.section):''));
    out.push(...markdown(text,cells));
    return out;
  }
  function footer(cells){
    const items=buttons();
    s.column=Math.min(s.column,items.length-1);
    const rendered=items.map((item,i)=>menuButton({shortcut:item.key||item.shortcut,label:item.label},i===s.column));
    const list=rows(),drafts=list.filter(row=>row.entry.draft&&!row.entry.decision&&!row.entry.issue).length;
    const hint=s.mode==='confirm'?'y create · ↑↓ scroll · Esc back':s.reading?'↑↓ scroll   Space/PgDn PgUp page   Home/End   Esc choose item':
      s.mode!=='list'?'←→ move   Enter select   Esc back':'↑↓ item   Tab read   ←→ move   Enter select   PgUp/PgDn preview';
    const progress=s.working?loadingFrame()+' '+s.working+'…':s.active?loadingFrame()+' '+s.active.phase+(s.queue.length?' · '+s.queue.length+' queued':''):'';
    const status=[progress,s.notice||(progress?'':accepted().length+' accepted · '+drafts+' to decide · '+list.filter(row=>!row.entry.draft&&!row.entry.decision&&!row.entry.issue).length+' to analyze')].filter(Boolean).join(' · ');
    const path=['Todo to issues',...({confirm:['Create'],route:['Labels'],discuss:['Discuss with']}[s.mode]||[])];
    return [menuDivider(cells,path),...wrapButtons(rendered,cells,stringWidth),hint,status].map((line,i,lines)=>footerRow(fit(line,cells),cells,i===lines.length-1));
  }

  const api={
    s,rows,reload,
    running:()=>Boolean(s.active||s.working),
    render(cells,height){
      cells=Math.max(20,cells);height=Math.max(8,height);
      const list=rows();
      s.index=Math.max(0,Math.min(s.index,list.length-1));
      const linked=s.items.filter(item=>item.issues.length).length,done=s.items.filter(item=>item.done&&!item.issues.length).length;
      const out=[color(fit(['Todo to issues  '+repo,count(list.length,'item'),...(linked?[linked+' already issues']:[]),...(done?[done+' checked off']:[])].join('  |  '),cells),'1;36')];
      const bottom=footer(cells),space=height-1-bottom.length;
      const size=s.mode==='confirm'?0:Math.min(list.length,Math.max(1,Math.floor((space-3)/3)));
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
      const position=details.length>room?' '+(s.scroll+1)+'–'+Math.min(details.length,s.scroll+room)+' of '+details.length+' ':'';
      out.push(color(fit(('─'+position).padEnd(cells,'─'),cells),s.reading?'30;103':'90'));
      out.push(...details.slice(s.scroll,s.scroll+room).map(line=>fit('  '+line,cells)));
      while(out.length<height-bottom.length)out.push('');
      return [...out,...bottom].slice(0,height).join('\n');
    },
    key(k){
      if(/^(?:\x1b\[[AB]){2,}$/.test(k)){for(const arrow of k.match(/\x1b\[[AB]/g))api.key(arrow);return;}
      if(k==='\x03')k='q';
      if(k!=='q')leaving=false;
      if(k!=='r'&&k!=='\r')replacing='';
      const scroll=s.reading||s.mode==='confirm';
      if(k==='\x1b[5~'||k==='\x1b[6~'||k===' '){s.scroll=Math.max(0,s.scroll+(k==='\x1b[5~'?-page:page));return;}
      if(k==='\x1b[H'||k==='\x1b[F'){s.scroll=k==='\x1b[H'?0:Infinity;return;}
      if(k==='\x1b'&&s.mode==='list'){s.reading=false;return;}
      if(['\x1b[A','k','\x1b[B','j'].includes(k)){
        const step=k==='\x1b[A'||k==='k'?-1:1;
        if(scroll)s.scroll=Math.max(0,s.scroll+step);
        else if(s.mode==='list'){s.index=Math.max(0,Math.min(rows().length-1,s.index+step));s.scroll=0;s.notice='';}
        return;
      }
      if(k==='q'&&s.mode!=='list')return choose('list');
      const items=buttons();
      if(k==='\x1b[D'||k==='\x1b[C'){s.column=(s.column+(k==='\x1b[D'?items.length-1:1))%items.length;return;}
      const item=k==='\r'?items[s.column]:items.find(x=>x.shortcut===k||(k==='\x1b'&&x.shortcut==='Esc'));
      if(!item){if(k==='a'&&s.mode==='list'&&current()&&!current().entry.draft&&!pending(current().id))decide('accepted');return;}
      // Creating issues needs its own key, never Enter or key repeat.
      if(k==='\r'&&item.explicit){s.notice='Press y to confirm.';return;}
      if(s.working&&item.shortcut!=='q'&&item.shortcut!=='\t')return note(s.working+' is in progress.');
      return item.action();
    }
  };
  reload();
  return api;
}
