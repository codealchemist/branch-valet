// The BMAD stories of a project, by epic, over the issue list: which ones are ready, which
// have an issue, and the exact text that each one gets. It only shows and asks. The work is
// in story-issues.mjs.
import stringWidth from 'string-width';
import {stripVTControlCharacters} from 'node:util';
import wrapAnsi from 'wrap-ansi';
import {color,fitWidth,footerRow,loadingFrame,menuButton,menuDivider,actionLines,listHelp,scrollHelp} from './dashboard.mjs';
import {markdown} from './markdown.mjs';
import {decided} from './outbox.mjs';
import {clean} from './pr-model.mjs';
import {privacyView} from './privacy-view.mjs';
import {headerLines} from './running-work.mjs';
import {rowText,storyLabels} from './story-issues.mjs';
import {CHANGE_TYPES,typeName} from './change-types.mjs';
import {updateNotice} from './updates.mjs';
import {wheelRows} from './wheel.mjs';

const one=text=>clean(text||'').replace(/\s+/g,' ').trim();
const pad=(text,cells)=>{const line=fitWidth(text,Math.max(0,cells-1));return line+' '.repeat(Math.max(0,cells-stringWidth(line)));};
const TONE={detail:'90',decide:'35',ready:'36',waiting:'90',published:'33',progress:'33',review:'33',done:'32',check:'31'};
const web=path=>path.split('/').map(encodeURIComponent).join('/');

// app: see storyConsole(). header() gives what headerLines() needs. auto() says whether Auto
// Send starts what is ready. go(where) changes the view.
export function createStoriesView({repo,app,agents=()=>[],discuss,header=()=>({jobs:[]}),waiting=()=>'',system=()=>'',paint=()=>{},open=()=>{},go=()=>{},leave=()=>go('issues'),jump=()=>{},quit=()=>{},auto=()=>false}){
  const s={index:0,scroll:0,full:false,reading:false,asking:null,choosing:null,privacy:null,column:0,message:'',paneTop:0,page:8};
  const chosen=new Set();
  const rows=()=>app.rows(),selected=()=>{const list=rows();s.index=Math.max(0,Math.min(s.index,list.length-1));return list[s.index];};
  const say=text=>{s.message=one(text);paint();};
  const picked=()=>rows().filter(row=>chosen.has(row.number)&&row.can);
  const targets=()=>{const list=picked(),row=selected();return list.length?list:row?[row]:[];};
  const issues=n=>n===1?'issue':n+' issues';
  const whyNot=row=>row.issue?'Story '+row.number+' already has issue #'+row.issue.number+'.':row.why||'Story '+row.number+' is '+rowText(row).toLowerCase()+'.';
  function refused(list){
    if(!list.length)return 'There are no stories.';
    if(app.s.busy)return 'Issues are being created.';
    const wrong=list.find(row=>!row.can||row.needs&&!list.some(other=>other.number===row.needs));
    return wrong?whyNot(wrong):'';
  }
  // Stories that do not say their type ask for it first, one after the other.
  function ask(){
    const list=targets().map(({number,mark,type})=>({number,mark,type}));
    s.column=0;s.scroll=0;
    if(list.every(item=>item.type))s.asking=list;else s.choosing=list;
  }
  const untold=()=>s.choosing?.find(item=>!item.type);
  function chose(type){
    untold().type=type;s.column=0;s.scroll=0;
    if(!untold()){s.asking=s.choosing;s.choosing=null;}
  }
  async function publish(numbers,marks,types){
    s.asking=null;s.column=0;
    // After a failure the selection stays, to try again.
    try{const done=await app.publish(numbers,marks,types);chosen.clear();say(app.said(done));}
    catch(error){say(error.message);}
  }
  function decide(){
    const {number}=selected(),{store,problems,title}=app.held.get(number);
    s.privacy={number,view:privacyView(store,{target:'the issue of story '+number+': '+title,problems,paint,outcome:{
      accept:'Accepting publishes this in the issue.',
      rejected:'No issue is created. Correct the story in its file, and merge that.',
      accepted:'The issue is created now with the accepted values.',
      submit:rejected=>rejected?'Do not create the issue':'Create the issue on GitHub'}}),store};
  }
  function decidedNow(){
    const {number,store}=s.privacy,{accepted,rejected}=decided(store);
    s.privacy=null;
    const {mark,type}=app.held.get(number)||{};
    if(!mark)return say('Story '+number+' changed meanwhile. Publish it again to check the new text.');
    if(rejected.length){app.held.delete(number);return say('No issue was created. Correct story '+number+' in '+rows().find(row=>row.number===number)?.path+'.');}
    app.accept(number,accepted);
    return publish([number],{[number]:mark},{[number]:type});
  }

  // Like the other views: first what acts on the stories, then the rest.
  function groups(){
    const act=(shortcut,label,run,reason='')=>({shortcut,label,run,disabled:Boolean(reason),reason});
    if(s.agentChoice)return [[...agents().map((provider,i)=>act(String(i+1),provider,async()=>{
      const {row,commit}=s.agentChoice;
      s.agentChoice=null;s.column=0;
      if(!rows().some(item=>item.number===row.number&&item.state==='decide'&&item.mark===row.mark))return say('The story changed. Read it again.');
      try{s.decisionResult={number:row.number,text:await discuss(provider,row,commit)};say(s.decisionResult.text);}
      catch(error){say(error.message);}
    })),act('Esc','Back',()=>{s.agentChoice=null;s.column=0;})]];
    if(s.asking)return [[act('y','Create '+issues(s.asking.length),()=>publish(s.asking.map(item=>item.number),Object.fromEntries(s.asking.map(({number,mark})=>[number,mark])),Object.fromEntries(s.asking.map(({number,type})=>[number,type])))),act('Esc','Back',()=>{s.asking=null;s.column=0;})]];
    if(s.choosing)return [[...CHANGE_TYPES.map((type,i)=>act(String(i+1),typeName(type),()=>chose(type))),act('Esc','Back',()=>{s.choosing=null;s.column=0;})]];
    const row=selected(),list=targets(),first=[];
    if(row){
      if(row.state==='decide')first.push(act('d','Decide with BMAD',()=>{s.agentChoice={row,commit:app.s.commit};s.column=0;},!agents().length&&'Enable a discussion agent for this repository.'));
      if(app.held.has(row.number))first.push(act('U','Decide private data',decide,app.s.busy&&'Issues are being created.'));
      first.push(act('Space',chosen.has(row.number)&&row.can?'Unselect':'Select',()=>{chosen.has(row.number)?chosen.delete(row.number):chosen.add(row.number);if(s.index<rows().length-1)s.index++;s.scroll=0;},row.can?'':whyNot(row)),
        act('p','Create '+issues(list.length),ask,refused(list)));
    }
    first.push(act('f',s.full?'Show list':'Full screen',()=>{s.full=!s.full;s.scroll=0;}));
    if(row)first.push(row.issue?act('o','Open on GitHub',()=>open(row.issue.url)):act('o','Open story on GitHub',()=>open('https://github.com/'+repo+'/blob/'+app.s.commit+'/'+web(row.path))));
    return [first,[act('r','Refresh',()=>void app.refresh()),act('q','Quit',quit)]];
  }
  const buttons=()=>groups().flat();
  const press=item=>{if(item.disabled)return say(item.reason);s.message='';const result=item.run();paint();return result;};
  function move(step){s.index=Math.max(0,Math.min(rows().length-1,s.index+step));s.scroll=0;s.message='';paint();}
  function key(k){
    if(/^(?:\x1b\[[AB]){2,}$/.test(k)){for(const arrow of k.match(/\x1b\[[AB]/g))key(arrow);return;}
    if(k==='\x03')return quit();
    if(s.privacy){
      const result=s.privacy.view.key(k);
      if(result==='saved')return decidedNow();
      if(result)s.privacy=null;
      return paint();
    }
    if(k==='\x1b'){
      if(s.asking||s.choosing||s.agentChoice){s.agentChoice=s.asking=s.choosing=null;s.column=0;}
      else if(s.reading)s.reading=false;
      else if(s.full)s.full=false;
      else return leave();
      return paint();
    }
    const list=buttons();
    if(k==='\x1b[D'||k==='\x1b[C'){s.column=(Math.min(s.column,list.length-1)+(k==='\x1b[D'?list.length-1:1))%list.length;return paint();}
    if((k==='\t'||k==='\x1b[Z')&&!s.agentChoice&&!s.asking&&!s.choosing){const first=groups()[0].length;s.column=s.column<first?first:0;return paint();}
    const pane=s.reading||s.full||s.agentChoice||s.asking||s.choosing;
    const pressed=k==='\r'?list[Math.min(s.column,list.length-1)]:k===' '?!pane&&list.find(item=>item.shortcut==='Space'):list.find(item=>item.shortcut===k);
    if(pressed)return press(pressed);
    if(!s.agentChoice&&!s.asking&&!s.choosing){
      if(/^[1234]$/.test(k))return go(k);
      if(k==='g')return jump();
      if(k==='z'){s.reading=!s.reading;return paint();}
    }
    const page={'\x1b[5~':-s.page,'\x1b[6~':s.page,...(pane?{' ':s.page,'\x1b[H':-Infinity,'\x1b[F':Infinity}:{})}[k];
    const step={'\x1b[A':-1,k:-1,'\x1b[B':1,j:1}[k];
    if(page===undefined&&step&&!pane)return move(step);
    if(page??step){s.scroll=page===-Infinity?0:Math.max(0,s.scroll+(page??step));paint();}
  }
  function wheel(lines,row){
    if(s.privacy)s.privacy.view.wheel(lines);
    else if(!s.full&&!s.agentChoice&&!s.asking&&!s.choosing&&row<=s.paneTop)return move(wheelRows(lines));
    else s.scroll=Math.max(0,s.scroll+lines);
    paint();
  }

  const wrap=(text,width)=>wrapAnsi(clean(text),Math.max(8,width),{hard:true}).split('\n');
  const shown=text=>text.replace(/^<!--.*?-->\n/,'');
  // The last line while there is nothing else to say, never empty.
  const hint=row=>s.agentChoice?'Choose a discussion agent, or press Esc to go back.':s.choosing?'What type of change is story '+untold().number+'? It decides the section of the changelog.':s.asking?'Press y to create them on GitHub, or Esc to go back.':!row?app.s.rows?'There are no stories yet.':'Reading the stories.':
    row.issue?'Press o to open the issue of this story.':row.can?'Press p to create the issue, or Space to select more stories first.':whyNot(row);
  const labels=(row,type)=>[...storyLabels(row,type),...(row.type||type?[]:['the type that you choose'])].join(', ')+(storyLabels(row,type).includes('status:ready')?row.state==='waiting'?'. It waits on GitHub until what comes first is closed':'':'. No status:ready, because '+(row.hitl?'it is for a person':row.after?'story '+row.after+' comes first':'it is not ready'));
  const later=row=>[...(row.later||[]).map(text=>'For you after the build: '+text),...(row.issue?[]:row.asks||[]).map(text=>'! This may still ask for you. If it is settled, go on: '+text)];
  function question(width){
    const typed=new Map(s.asking.map(({number,type})=>[number,type])),list=s.asking.map(({number})=>rows().find(row=>row.number===number)).filter(Boolean),start=list.filter(row=>row.state==='ready'&&!row.hitl);
    return [...wrap('The text is copied from the stories as it is. This creates on GitHub:',width),'',
      ...list.flatMap(row=>[...wrap(row.number+'  '+row.title,width),color(fitWidth('     Labels: '+labels(row,typed.get(row.number)),width),'90'),...later(row).flatMap(text=>wrap('     '+text,width))]),'',
      ...(app.also(list).length?[...app.also(list).flatMap(text=>wrap('+  '+text,width)),'']:[]),
      ...(start.length?wrap(auto()?'Auto Send is on, so an agent starts on '+(start.length===1?'story '+start[0].number:start.length+' stories')+' by itself.':'Auto Send is off, so nothing starts until you press w in Issues.',width):[]),
      ...wrap('Private data is checked first, and a finding holds back that issue.',width)];
  }
  function choice(width){
    const {number}=untold(),row=rows().find(row=>row.number===number);
    return [...wrap('Story '+number+(row?' · '+row.title:''),width),'',...wrap('The story does not say what type of change it is. The type becomes a label of its issue and gives the section of the changelog. To skip this question, add it to the story, such as Change: fix.',width),'',...(row?markdown(shown(row.post.body),width):[])];
  }
  function pane(row,width){
    if(s.agentChoice)return wrap('Choose an agent to decide story '+s.agentChoice.row.number+' with BMAD. '+s.agentChoice.row.open,width);
    if(s.asking)return question(width);
    if(s.choosing)return choice(width);
    if(!row){
      if(!app.s.rows)return wrap(app.s.error?'The stories could not be read. r tries again.':'Reading the stories from GitHub…',width);
      return wrap(app.s.plan?.tree&&app.s.problems.length?app.s.problems.join(' '):'The default branch has no written stories. Create them with BMAD and merge them. Then they appear here.',width);
    }
    const notes=[row.path,s.decisionResult?.number===row.number?s.decisionResult.text:'',row.why||'',row.open?'Decide it with BMAD (bmad-agent-po). The answer replaces that line in the story, as a line that starts with Decision:. Once that is merged, the issue can be created.':'',
      ...later(row),row.changed?'The story and issue #'+row.issue.number+' have a different text. BranchValet does not change the issue.':'',
      row.next?'Its turn has come. Add status:ready to issue #'+row.issue.number+' with l in Issues.':'',
      app.held.has(row.number)?'Private data was found, so no issue was created. U decides.':'',
      row.can?'Labels: '+labels(row):''].filter(Boolean);
    return [...notes.flatMap(text=>wrap(text,width)),'',...markdown(shown(row.issue?row.issue.body:row.post.body),width)];
  }
  function render(width,height){
    width=Math.max(1,width);
    if(s.privacy)return s.privacy.view.render(width,height);
    // What stopped being possible is no longer selected.
    if(app.s.rows)for(const number of chosen)if(!rows().some(row=>row.number===number&&row.can))chosen.delete(number);
    const measure=line=>stripVTControlCharacters(line).length,list=rows(),row=selected(),parts=groups(),items=parts.flat();
    s.column=Math.min(s.column,items.length-1);
    const top=header(),views=top.tabs?.items.length;
    const help=s.agentChoice||s.asking||s.choosing?'↑↓ scroll   ←→ move   Enter select   Esc back':s.reading||s.full?scrollHelp(s.full?'f/Esc show list':'z/Esc choose story'):listHelp('story',{views});
    let before=0;
    const drawn=actionLines(parts.map(part=>{
      const at=s.column-before;before+=part.length;
      return {index:part[at]?at:0,buttons:part.map((item,i)=>menuButton({...item,label:item.label+(item.disabled?' · not now':'')},i===at))};
    }),width,height,measure);
    const note=s.message||app.s.busy||(app.s.error?'Could not read the stories · '+app.s.error:items[s.column].reason)||app.s.problems[0]||hint(row);
    const footer=[menuDivider(width,s.asking?['Create '+issues(s.asking.length)+' in '+repo+'?']:s.choosing?['Type of story '+untold().number]:[]),...drawn,help,note].map((line,i,all)=>footerRow(fitWidth(line,width),width,i===all.length-1));
    const out=headerLines({update:updateNotice(),...top,title:'Stories  '+repo+(chosen.size?'  |  '+chosen.size+' selected':''),running:running(),wait:waiting(),system:system(),updated:app.s.at?new Date(app.s.at).toLocaleTimeString():'not read yet',polling:Boolean(app.s.loading),frame:loadingFrame(),limit:height<24?1:3},width);
    if(!s.full&&!s.agentChoice&&!s.asking&&!s.choosing&&list.length){
      const agent=width>=70?12:0,state=Math.min(36,Math.floor(width*0.4)),title=Math.max(8,width-12-agent-state);
      const cells=(number,name,text,issue)=>pad(number,7)+pad(name,title)+pad(text,state)+(agent?pad(issue,agent):'');
      out.push(color('─'.repeat(width),'90'),color(fitWidth('     '+cells('STORY','TITLE','STATE','ISSUE'),width),'1;36'));
      const lines=list.flatMap((item,i)=>{
        const on=i===s.index,mark=chosen.has(item.number)?'✓':app.held.has(item.number)?'!':' ';
        const line=(on?'> ':'  ')+mark+'  '+cells(item.number,clean(item.title),app.held.has(item.number)?'Private data to decide':rowText(item),item.issue?'#'+item.issue.number:'—');
        return [...(item.first?[{text:color(fitWidth('  Epic '+item.epic+(item.epicTitle?': '+clean(item.epicTitle):''),width),'1')}]:[]),{at:i,text:color(fitWidth(line,width).padEnd(width),on?'30;103':TONE[item.state])}];
      });
      const room=height-out.length-footer.length,size=Math.max(1,Math.min(lines.length,Math.floor(room/2))),place=lines.findIndex(line=>line.at===s.index);
      const from=Math.max(0,Math.min(place-Math.floor(size/2),lines.length-size));
      out.push(...lines.slice(from,from+size).map(line=>line.text));
    }
    const captionAt=out.length;out.push('');
    const room=Math.max(1,height-out.length-footer.length),lines=pane(row,Math.max(8,width-2)),end=Math.max(0,lines.length-room);
    s.scroll=Math.min(s.scroll,end);s.paneTop=captionAt;s.page=Math.max(1,room-1);
    const caption=' '+(s.asking?'Create '+issues(s.asking.length):s.choosing?'Story '+untold().number:row?'Story '+row.number+' · '+(row.issue?'issue #'+row.issue.number:row.can?'the issue it would have':'preview'):'Stories')+(end?' · '+(s.scroll+1)+'–'+Math.min(lines.length,s.scroll+room)+' of '+lines.length:'')+' ',left=Math.max(0,Math.floor((width-caption.length)/2));
    out[captionAt]=color(fitWidth('─'.repeat(left)+caption+'─'.repeat(Math.max(0,width-left-caption.length)),width),s.reading?'30;103':'90');
    out.push(...lines.slice(s.scroll,s.scroll+room).map(line=>'  '+line));
    while(out.length<height-footer.length)out.push('');
    return [...out.slice(0,height-footer.length),...footer].join('\n');
  }
  const running=()=>Boolean(app.s.busy||app.s.loading||header().jobs.length);
  return {s,key,wheel,render,running,say,buttons,refresh:(age=0)=>app.refresh(age),count:()=>app.s.rows?.length};
}
