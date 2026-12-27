// Decision screen for private data, keys and credentials that a push or a post would publish. One row per value.
// Each is accepted or rejected on its own. Values stay masked: the row says
// where to look. Same layout and keys as the other decision screens.
import stringWidth from 'string-width';
import {decide,oneByOne} from './approvals.mjs';
import {isImage} from './clean-image.mjs';
import {color,fitWidth as fit,footerRow,loadingFrame,menuButton,menuDivider,wrapButtons} from './dashboard.mjs';
import {diffText,prettyDiff} from './diff-view.mjs';
import {literalLines,textLines} from './markdown.mjs';
import {clean,providerName} from './pr-model.mjs';
import {POLICY,TYPES,policyLine} from './privacy.mjs';

const count=(n,word)=>n+' '+word+(n===1?'':'s');
const pad=(text,cells)=>{const line=fit(text,cells);return line+' '.repeat(Math.max(0,cells-stringWidth(line)));};
const COMMIT=/^Commit (?:message|author)$/;
const place=item=>item.path+(item.line?':'+item.line:'');

// tools: {target, discuss, problems, outcome, paint(), loadFinding(item, {reveal}),
// showImages(items, start)}. outcome replaces what the
// screen says about a push: {accept, accepted, rejected, submit(rejected)}. key() returns 'saved', 'cancel' or 'discuss'.
export function privacyView(store,tools={}){
  const {pending:p,decision,provider}=store.read();
  if(!oneByOne(p?.kind)||decision)throw Error('No undecided request.');
  const items=p.items,name=p.kind==='secrets'?'Security review':'Privacy review',target=tools.target||'this change',{outcome}=tools;
  const marks=new Map(Object.entries(p.marks||{}).filter(([key])=>items.some(item=>item.key===key)));
  let index=0,column=0,scroll=0,mode='list',message='',notice='',page=8,reveal=false,find=false;
  const paint=tools.paint||(()=>{}),diffs=new Map();

  const current=()=>items[index],strict=item=>TYPES[item.type].strict;
  const marked=kind=>items.filter(item=>marks.get(item.key)===kind),open=()=>items.filter(item=>!marks.has(item.key));
  // A rejected capture is left out, and only the rest goes back to the agent.
  const returned=()=>marked('rejected').filter(item=>!item.capture);
  const pictures=tools.showImages?items.filter(item=>item.capture||['image','file'].includes(item.type)&&item.commit&&isImage(item.path)):[];
  const hasDiff=item=>Boolean(tools.loadFinding&&item.commit&&!['image','file'].includes(item.type)&&!COMMIT.test(item.path));
  const personal=item=>hasDiff(item)&&!strict(item);
  function diffOf(item){
    const key=item.key+(reveal?' shown':'');
    if(!diffs.has(key)){
      const entry={loading:true};
      diffs.set(key,entry);
      Promise.resolve().then(()=>tools.loadFinding(item,{reveal})).then(text=>{entry.text=diffText(text);},error=>{entry.error=clean(error.message);})
        .finally(()=>{entry.loading=false;paint();});
    }
    return diffs.get(key);
  }
  function choose(next){index=next;scroll=0;hide();}
  // The value leaves the screen with its finding.
  function hide(){reveal=false;for(const key of diffs.keys())if(key.endsWith(' shown'))diffs.delete(key);}
  function toggleValue(){if(reveal)hide();else reveal=true;}
  function openImage(){
    Promise.resolve().then(()=>tools.showImages(pictures,pictures.indexOf(current()))).catch(error=>{notice='Could not open the image. '+clean(error.message);}).finally(paint);
  }
  // Keeps the marks with the request until it is decided.
  function saveMarks(){
    const state=store.read();
    if(state.pending?.id!==p.id||state.decision)return;
    state.pending.marks=Object.fromEntries(marks);store.save(state);
  }
  function show(next,at=0){mode=next;column=at;scroll=0;notice='';}
  function mark(kind){
    const {key}=current();
    show('list');
    if(marks.get(key)===kind)marks.delete(key);
    else{
      marks.set(key,kind);
      const next=[...items.keys()].map(i=>(index+1+i)%items.length).find(i=>!marks.has(items[i].key));
      if(next===undefined)notice='Everything is decided. Press s to submit.';
      else choose(next);
    }
    saveMarks();
  }
  // Keys and credentials are confirmed one at a time.
  const accept=()=>strict(current())&&marks.get(current().key)!=='accepted'?show('accept',1):mark('accepted');
  function acceptRest(){
    const rest=open().filter(item=>!strict(item));
    for(const item of rest)marks.set(item.key,'accepted');
    saveMarks();
    const left=open();
    if(!left.length)return submit();
    choose(items.indexOf(left[0]));
    notice=(rest.length?'Accepted '+count(rest.length,'finding')+'. ':'')+left.length+' left to decide one by one.';
  }
  function submit(){
    const left=open();
    if(left.length){choose(items.indexOf(left[0]));notice=count(left.length,'finding')+' still to decide. Press a to accept or x to reject.';return;}
    // Without an agent that continues, there is nobody to instruct.
    const instruct=!outcome&&returned().length;
    show(instruct?'note':'confirm',instruct?0:1);
  }
  function save(){
    const accepted=new Set(items.flatMap((item,i)=>marks.get(item.key)==='accepted'?[i]:[]));
    decide(store,p.id,accepted,accepted.size===items.length?'':message.trim()||'Remove the rejected data.');
    return 'saved';
  }
  function discuss(){
    const left=open(),later=left.filter(item=>item.capture);
    if(!returned().length&&later.length===left.length){notice=left.length?'Only captures are left. Press a to accept or x to leave out.':'Everything is decided. Press s to submit.';return;}
    for(const item of left)marks.set(item.key,'rejected');
    message=(message||'Fixing this with the user in an interactive discussion.').slice(0,2000);
    save();
    if(later.length){
      // Nobody decided these, so they are asked again.
      const state=store.read();
      for(const item of later)delete state.captureChoices[item.key];
      store.save(state);
    }
    return 'discuss';
  }
  function buttons(){
    const back={shortcut:'Esc',label:'Back',action:()=>show('list')};
    if(mode==='accept')return [{shortcut:'y',explicit:true,label:'Publish this '+TYPES[current().type].label.toLowerCase(),action:()=>mark('accepted')},back];
    if(mode==='confirm')return [{shortcut:'y',explicit:true,label:outcome?outcome.submit(marked('rejected').length):returned().length?'Confirm and send back to '+provider:marked('rejected').length?'Confirm and resume '+provider:'Confirm acceptance and resume '+provider,action:save},back];
    const value=personal(current())?[{shortcut:'e',label:reveal?'Hide value':'Show value',action:toggleValue}]:[];
    if(mode==='viewer')return [...value,back];
    const state=marks.get(current().key),refuse=current().capture?'Leave out':'Reject';
    return [
      ...(hasDiff(current())?[{shortcut:'v',label:'View diff',action:()=>{show('viewer');find=true;}},...value]:[]),
      ...(pictures.includes(current())?[{shortcut:'v',label:'View image',action:openImage}]:[]),
      {shortcut:'a',label:state==='accepted'?'Clear accept':'Accept',action:accept},
      {shortcut:'x',label:state==='rejected'?'Clear '+refuse.toLowerCase():refuse,action:()=>mark('rejected')},
      {shortcut:'s',label:'Submit',action:submit},
      ...(items.some(item=>!strict(item))?[{shortcut:'A',label:'Accept rest, except keys and credentials',action:acceptRest}]:[]),
      ...(tools.discuss?[{shortcut:'D',label:'Fix in discussion',action:discuss}]:[]),
      {shortcut:'Esc',label:'Decide later',action:()=>'cancel'}
    ];
  }
  // The whole diff of the file version, or only what is around the finding.
  function diffLines(item,cells,rows){
    const {loading,error,text}=diffOf(item);
    if(loading)return {lines:[loadingFrame()+' Loading diff…'],at:0};
    if(error)return {lines:textLines(error,cells),at:0};
    return text.trim()?prettyDiff(text,cells,{header:false,focus:{line:item.line,rows}}):{lines:['No textual diff.'],at:0};
  }
  function details(cells){
    const item=current(),out=[];
    if(mode==='viewer'){
      const {lines,at}=diffLines(item,cells);
      if(find&&!diffOf(item).loading){find=false;scroll=Math.max(0,at-3);}
      return lines;
    }
    const say=(text,tone)=>out.push(...textLines(text,cells).map(line=>tone?color(line,tone):line));
    if(mode==='confirm'||mode==='note'){
      if(outcome)say(marked('rejected').length?outcome.rejected:outcome.accepted);
      else say(returned().length?'The work goes back to '+providerName(provider)+' with the place of each rejected value, not the value. It has to rebuild its unpushed commits without the data, and everything is checked again.':
        'Accepted values may be published in the file where they were found. A new value, or the same one in another file, asks again.');
      if(marked('rejected').some(item=>item.capture))say('Rejected captures are left out of the pull request. The agent is not asked for others.');
      return out;
    }
    if(mode==='accept')say((outcome?.accept||'Accepting lets the next push publish this.')+' Anyone who can read the repository will be able to read it, also in its history.','1;33');
    out.push(color(item.title,'1'));
    out.push(...literalLines([item.path+(item.line?', line '+item.line:''),item.commit?'commit '+item.commit.slice(0,10):'',item.count>1?'found '+item.count+' times':'',item.preview].filter(Boolean).join(' · '),cells));
    if(item.context)out.push(...literalLines(item.context,cells).map(line=>color(line,'33')));
    out.push('');
    if(item.type==='private-key'||item.type==='credential'){
      if(item.published)say('This value is already in a published file. Removing it here does not help: revoke or replace it now.','31');
      else say('Reject it unless it is a test value. If it was ever published or shared, revoke or replace it too.');
    }else if(item.type==='public-key')say('A public key gives no access by itself, but it can identify a person or a server.');
    else if(item.type==='policy')say('After the merge, this file lets the listed personal data through without asking. Check every entry.');
    else if(item.capture)say((pictures.includes(item)?'Press v to see it before you decide. ':'')+'If you accept it, it is uploaded to GitHub with the text of the pull request, and not added to the repository. In a public repository anyone can see it. GitHub does not say how to delete an upload.');
    else if(['image','file'].includes(item.type))say((pictures.includes(item)?'Press v to see it before you decide.':'Open it before you decide.')+' Images can show names, tokens or private screens.');
    if(hasDiff(item)){
      out.push('',color('Diff in commit '+item.commit.slice(0,10)+(item.line?' · ⚑ marks the finding':'')+(reveal?' · personal data is visible':''),reveal?'1;33':'1;36'));
      out.push(...diffLines(item,cells,item.line?4:undefined).lines);
    }else if(item.commit&&!COMMIT.test(item.path)&&!pictures.includes(item))out.push('',...literalLines('To see it, in the checkout: git show '+item.commit.slice(0,10)+' -- '+item.path,cells).map(line=>color(line,'90')));
    if(item.allowable){
      out.push('');
      say('If this belongs in the project, merge an entry like this into the "allow" list of '+POLICY+':','90');
      out.push(...literalLines(policyLine(item),cells).map(line=>color(line,'90')));
    }
    for(const problem of tools.problems||[])out.push(...textLines('Policy ignored in part: '+problem,cells).map(line=>color(line,'33')));
    return out;
  }
  function footer(cells){
    const list=buttons();column=Math.min(column,list.length-1);
    const rendered=list.map((item,i)=>menuButton({shortcut:item.shortcut,label:item.label},i===column));
    const hint=mode==='viewer'?'↑↓ scroll   Space/PgDn PgUp page   Home/End   Esc back':mode==='note'?'Optional: type instructions for '+provider+' · Enter continue · Esc cancel':
      mode==='list'?'↑↓ finding   Wheel PgUp/PgDn details   ←→ move   Enter select   Esc decide later':'y confirm · Esc back';
    const status=mode==='note'?'Instructions › '+message.slice(-Math.max(1,cells-20))+'█':
      notice||marked('accepted').length+' accepted · '+marked('rejected').length+' rejected · '+open().length+' to decide';
    return [menuDivider(cells,[name,...(mode==='list'?[]:[mode==='viewer'?'Diff':'Confirm'])]),...wrapButtons(rendered,cells,stringWidth),hint,status]
      .map((line,i,lines)=>footerRow(fit(line,cells),cells,i===lines.length-1));
  }
  return {
    provider,
    running:()=>[...diffs.values()].some(entry=>entry.loading),
    render(cells,height){
      cells=Math.max(20,cells);height=Math.max(8,height);
      const out=[color(fit(name+' · '+target+(p.sha?' · '+p.sha.slice(0,10):'')+' · '+count(items.length,'finding'),cells),'1;36')],bottom=footer(cells);
      const space=height-out.length-bottom.length,size=Math.max(1,Math.min(items.length,Math.floor((space-3)/2)));
      const widths=[12,Math.min(30,Math.max(12,Math.floor(cells*0.3)))];
      const row=(state,what,where)=>pad(state,widths[0])+pad(what,widths[1])+' '+where;
      if(mode!=='viewer')out.push(color('─'.repeat(cells),'90'),color(fit('  '+row('DECISION','WHAT','WHERE'),cells),'1;36'));
      const start=Math.max(0,Math.min(index-Math.floor(size/2),items.length-size));
      if(mode!=='viewer')items.slice(start,start+size).forEach((item,i)=>{
        const active=start+i===index,state=marks.get(item.key);
        const line=pad((active?'> ':'  ')+row(state==='accepted'?'✓ accepted':state==='rejected'?'✗ rejected':'○ decide',TYPES[item.type].label+(TYPES[item.type].low?' (low)':''),clean(place(item))),cells);
        out.push(active?color(line,'30;103'):state?color(line,state==='accepted'?'32':'31'):line);
      });
      const lines=details(cells-2),room=Math.max(0,height-out.length-1-bottom.length);
      page=Math.max(1,room-1);
      scroll=Math.max(0,Math.min(scroll,lines.length-room));
      const position=(mode==='viewer'?' '+clean(place(current()))+' ':'')+(lines.length>room?' '+(scroll+1)+'–'+Math.min(lines.length,scroll+room)+' of '+lines.length+' ':'');
      out.push(color(fit(('─'+position).padEnd(cells,'─'),cells),'90'),...lines.slice(scroll,scroll+room).map(line=>fit('  '+line,cells)));
      while(out.length<height-bottom.length)out.push('');
      return [...out,...bottom].slice(0,height).join('\n');
    },
    wheel(lines){scroll=Math.max(0,scroll+lines);},
    key(k){
      // Fast key repeat can deliver several arrows at once.
      if(/^(?:\x1b\[[AB]){2,}$/.test(k)){for(const arrow of k.match(/\x1b\[[AB]/g))this.key(arrow);return;}
      if(mode==='note'){
        if(k==='\x1b'){message='';return show('list');}
        if(k==='\r')return show('confirm',1);
        if(k==='\x7f'||k==='\b'){message=message.slice(0,-1);return;}
        if(!/[\x00-\x1f]/.test(k))message=(message+clean(k)).slice(0,2000);
        return;
      }
      if(k==='\x1b[5~'||k==='\x1b[6~'||k===' '){scroll=Math.max(0,scroll+(k==='\x1b[5~'?-page:page));return;}
      if(mode==='viewer'&&['\x1b[H','\x1b[F'].includes(k)){scroll=k==='\x1b[H'?0:Infinity;return;}
      if(['\x1b[A','k','\x1b[B','j'].includes(k)){
        const step=k==='\x1b[A'||k==='k'?-1:1;
        if(mode==='list'){choose(Math.max(0,Math.min(items.length-1,index+step)));notice='';}
        else if(mode==='viewer')scroll=Math.max(0,scroll+step);
        return;
      }
      const list=buttons();
      if(k==='\x1b[D'||k==='\x1b[C'){column=(column+(k==='\x1b[D'?list.length-1:1))%list.length;return;}
      const item=k==='\r'?list[column]:list.find(x=>x.shortcut===k||(k==='\x1b'&&x.shortcut==='Esc'));
      if(!item)return;
      // Explicit buttons need their own key, never Enter or key repeat.
      if(k==='\r'&&item.explicit){notice='Press y to confirm.';return;}
      return item.action();
    }
  };
}
