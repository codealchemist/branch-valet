// Shown when the agent's checkout and GitHub both have new commits. Same layout
// and keys as the other decision screens.
import stringWidth from 'string-width';
import {choose} from './approvals.mjs';
import {color,fitWidth as fit,footerRow,loadingFrame,menuButton,menuDivider,wrapButtons} from './dashboard.mjs';
import {diffText,prettyDiff} from './diff-view.mjs';
import {compareVersions,comparisons,explain} from './divergence.mjs';
import {textLines} from './markdown.mjs';
import {clean,providerName} from './pr-model.mjs';
import {privacyView} from './privacy-view.mjs';
import {approvalView} from './review-screen.mjs';

export const decisionView=(store,tools)=>({diverged:divergenceView,privacy:privacyView,secrets:privacyView}[store.read().pending?.kind]||approvalView)(store,tools);

const count=(n,word)=>n+' '+word+(n===1?'':'s');
const pad=(text,cells)=>{const line=fit(text,cells);return line+' '.repeat(Math.max(0,cells-stringWidth(line)));};
const CHANGE={A:'added',M:'changed',D:'deleted',T:'type changed'};

// tools: {target, git(...args), openText(name,text), discuss, paint()}
export function divergenceView(store,tools){
  const {pending:p,decision,provider}=store.read();
  if(p?.kind!=='diverged'||decision)throw Error('No undecided request.');
  const paint=tools.paint||(()=>{}),diffs=new Map();
  let compared,failure='',loading=false,index=0,scroll=0,column=0,view=0,mode='list',choice='',reading=false,notice='',page=8;

  function load(){
    if(compared||loading||failure)return;
    loading=true;
    Promise.resolve().then(()=>compareVersions(tools.git,p)).then(result=>{compared=result;},error=>{failure=clean(error.stderr||error.message);})
      .finally(()=>{loading=false;paint();});
  }
  const file=()=>compared?.files[index];
  function diff(){
    const path=file()?.path,key=view+'\0'+path;
    if(!path)return null;
    if(!diffs.has(key)){
      const entry={loading:true};
      diffs.set(key,entry);
      Promise.resolve().then(()=>tools.git('--literal-pathspecs','diff','--no-ext-diff','--no-textconv','--no-renames',...comparisons[view].range(p,compared.base),'--',path))
        .then(text=>{entry.text=diffText(text)||'';},error=>{entry.error=clean(error.stderr||error.message);}).finally(()=>{entry.loading=false;paint();});
    }
    return diffs.get(key);
  }
  function ask(kind){choice=kind;mode='confirm';column=1;scroll=0;notice='';}
  function show(next){mode=next;scroll=0;column=0;notice='';}
  function buttons(){
    const back={shortcut:'Esc',label:'Back',action:()=>show('list')};
    if(mode==='confirm')return [{shortcut:'y',explicit:true,label:'Confirm and resume '+providerName(provider),action:()=>{choose(store,p.id,choice);return 'saved';}},back];
    if(mode==='commits')return [back];
    return [
      {shortcut:'m',label:'Merge both',action:()=>ask('merge')},
      {shortcut:'t',label:'Accept theirs (GitHub)',action:()=>ask('theirs')},
      {shortcut:'u',label:'Accept ours (this checkout)',action:()=>ask('ours')},
      {shortcut:'c',label:'Compare: '+comparisons[(view+1)%comparisons.length].name.toLowerCase(),action:()=>{view=(view+1)%comparisons.length;scroll=0;}},
      {shortcut:'l',label:'Commits',action:()=>show('commits')},
      {shortcut:'\t',key:'Tab',label:reading?'Choose file':'Read diff',action:()=>{reading=!reading;}},
      ...(tools.openText?[{shortcut:'o',label:'Sublime',action:open}]:[]),
      ...(tools.discuss?[{shortcut:'D',label:'Discuss',action:()=>{choose(store,p.id,'discuss');return 'discuss';}}]:[]),
      {shortcut:'Esc',label:'Decide later',action:()=>'cancel'}
    ];
  }
  function open(){
    const entry=diff();
    if(!entry?.text){notice='Diff is not available yet.';return;}
    Promise.resolve().then(()=>tools.openText(file().path,entry.text)).then(text=>{notice=text;},error=>{notice='Could not open Sublime Text · '+clean(error.message);}).finally(paint);
  }
  function details(cells){
    if(mode==='confirm'){
      const [title,text]=explain(choice,p,compared);
      return [color(title,'1;36'),'',...textLines(text,cells),'',...textLines('Then '+providerName(provider)+' continues with the work. The privacy and security checks and the tests still run before any push.',cells)];
    }
    if(!compared)return [failure?color('Could not compare the versions · '+failure.split('\n')[0],'31'):loadingFrame()+' Comparing the versions…'];
    if(mode==='commits'){
      const list=(title,commits)=>[color(title,'1;36'),...(commits.length?commits.map(c=>'  '+clean(c.sha+'  '+c.subject+'  · '+c.author+', '+c.when)):['  none']),''];
      return [...list('Only in ours · this checkout',compared.mine),...list('Only in theirs · GitHub',compared.remote)];
    }
    if(!file())return ['Both versions have the same files. Only their commits differ. Merge both is safe.'];
    const entry=diff(),[from,to]=[['theirs','ours'],['common start','ours'],['common start','theirs']][view];
    return [color(comparisons[view].name+' · - '+from+' · + '+to,'1;36'),
      ...(entry.loading?[loadingFrame()+' Loading diff…']:entry.error?textLines(entry.error,cells):entry.text?prettyDiff(entry.text,cells,{header:false}).lines:['No difference in this comparison. Press c for the next one.'])];
  }
  load();
  return {
    provider,
    running:()=>loading||[...diffs.values()].some(entry=>entry.loading),
    render(cells,height){
      cells=Math.max(20,cells);height=Math.max(8,height);
      const out=[color(fit('Versions diverged · '+tools.target+' · '+p.branch,cells),'1;36')];
      if(p.note)out.push(...textLines(p.note,cells).slice(0,4).map(line=>color(fit(line,cells),'31')));
      if(compared&&mode!=='confirm')out.push(fit('Ours, this checkout: '+count(compared.mine.length,'new commit')+' · Theirs, GitHub: '+count(compared.remote.length,'new commit')+' · '+
        (compared.conflicts.length?count(compared.conflicts.length,'file')+' in conflict':'no conflicts expected'),cells));
      const items=buttons();column=Math.min(column,items.length-1);
      const rendered=items.map((item,i)=>menuButton({shortcut:item.key||item.shortcut,label:item.label},i===column));
      const hint=mode==='confirm'?'y confirm · Esc back':mode==='commits'||reading?'↑↓ scroll   Space/PgDn PgUp page   Esc '+(reading&&mode==='list'?'choose file':'back'):'↑↓ file   Tab read diff   Wheel scroll   c compare   ←→ move   Enter select   Esc decide later';
      const bottom=[menuDivider(cells,['Versions',...(mode==='list'?[]:[mode==='confirm'?'Confirm':'Commits'])]),...wrapButtons(rendered,cells,stringWidth),hint,notice||'Nothing changes until you confirm a choice.']
        .map((line,i,lines)=>footerRow(fit(line,cells),cells,i===lines.length-1));
      const files=mode==='list'&&compared?compared.files:[],space=height-out.length-bottom.length;
      const size=files.length?Math.min(files.length,Math.max(1,Math.floor((space-3)/3))):0;
      if(size){
        const row=(state,ours,theirs,path)=>pad(state,13)+pad(ours,14)+pad(theirs,14)+path;
        out.push(color('─'.repeat(cells),'90'),color(fit('  '+row('RESULT','OURS','THEIRS','FILE'),cells),'1;36'));
        const first=Math.max(0,Math.min(index-Math.floor(size/2),files.length-size));
        files.slice(first,first+size).forEach((item,i)=>{
          const active=first+i===index,state=item.conflict?'✗ conflict':item.ours&&item.theirs?'✓ combines':'✓ one side';
          const line=pad((active?'> ':'  ')+row(state,CHANGE[item.ours]||'—',CHANGE[item.theirs]||'—',clean(item.path)),cells);
          out.push(active?color(line,reading?'1;36':'30;103'):item.conflict?color(line,'31'):line);
        });
      }
      const lines=details(cells-2),room=Math.max(0,height-out.length-1-bottom.length);
      page=Math.max(1,room-1);
      scroll=Math.max(0,Math.min(scroll,lines.length-room));
      const position=lines.length>room?' '+(scroll+1)+'–'+Math.min(lines.length,scroll+room)+' of '+lines.length+' ':'';
      out.push(color(fit(('─'+position).padEnd(cells,'─'),cells),reading?'30;103':'90'),...lines.slice(scroll,scroll+room).map(line=>fit('  '+line,cells)));
      while(out.length<height-bottom.length)out.push('');
      return [...out,...bottom].slice(0,height).join('\n');
    },
    wheel(lines){scroll=Math.max(0,scroll+lines);},
    key(k){
      if(/^(?:\x1b\[[AB]){2,}$/.test(k)){for(const arrow of k.match(/\x1b\[[AB]/g))this.key(arrow);return;}
      if(k==='\x1b[5~'||k==='\x1b[6~'||k===' '){scroll=Math.max(0,scroll+(k==='\x1b[5~'?-page:page));return;}
      if(k==='\x1b[H'||k==='\x1b[F'){scroll=k==='\x1b[H'?0:Infinity;return;}
      if(k==='\x1b'&&reading&&mode==='list'){reading=false;return;}
      if(['\x1b[A','k','\x1b[B','j'].includes(k)){
        const delta=k==='\x1b[A'||k==='k'?-1:1;
        if(mode!=='list'||reading)scroll=Math.max(0,scroll+delta);
        else{index=Math.max(0,Math.min((compared?.files.length||1)-1,index+delta));scroll=0;}
        return;
      }
      const items=buttons();
      if(k==='\x1b[D'||k==='\x1b[C'){column=(column+(k==='\x1b[D'?items.length-1:1))%items.length;return;}
      const item=k==='\r'?items[column]:items.find(x=>x.shortcut===k||(k==='\x1b'&&x.shortcut==='Esc'));
      if(!item)return;
      if(k==='\r'&&item.explicit){notice='Press y to confirm.';return;}
      return item.action();
    }
  };
}
