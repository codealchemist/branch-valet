// The top controls and the tab that is open. Each tab is one file in tabs/.
import {render} from 'preact';
import {useCallback,useMemo,useState} from 'preact/hooks';
import {clock,MINUTE,midnight} from './format.js';
import {html} from './html.js';
import {useLive,useNow} from './live.js';
import {Choice,DayPicker} from './parts/controls.js';
import {Strip} from './parts/strip.js';
import {hideTip,Tip} from './parts/tip.js';
import {Day} from './tabs/day.js';
import {Month} from './tabs/month.js';
import {Runs} from './tabs/runs.js';
import {Spent} from './tabs/spent.js';
import {Tasks} from './tabs/tasks.js';
import {lookup} from './usage.js';

// controls: which ones the tab uses, at the right of the tabs.
export const TABS=[
  {id:'day',text:'Day',view:Day,controls:['agent','day']},
  {id:'runs',text:'Runs of the day',view:Runs,controls:['agent','day']},
  {id:'month',text:'Last 30 days',view:Month,controls:['agent']},
  {id:'tasks',text:'By task',view:Tasks,controls:[]},
  {id:'spent',text:'Where it went',view:Spent,controls:[]}
];
const START={
  // Without a day it is today, also after midnight.
  agent:null,day:null,hour:null,table:false,
  range:30,state:'all',who:'all',repo:'all',text:'',sort:'last',down:true,open:[],
  days:7,spentBy:null
};

function State({live}){
  const {state,closedAt,work,usage}=live;
  if(state==='closed')return html`<p>Not live since ${clock(closedAt)}. Press <b>u</b> in the Issues console to open it again.</p>`;
  if(state==='lost')return html`<p>Not live: the connection was lost. If you closed the console, open it and press <b>u</b> there.</p>`;
  if(state==='opening')return html`<p class="soft">Opening…</p>`;
  const damaged=work?.errors.length||usage?.failed;
  return html`
    <span class="live"><i></i>Live</span>
    ${damaged&&html`<p class="soft small">Some files could not be read, so part of this can be missing or old.</p>`}
    ${work&&!work.console&&html`<p class="soft small">The Issues console is closed: what is left is only read around runs.</p>`}
  `;
}

function Tabs({open,pick}){
  const step=(event,by)=>{
    const next=TABS[(TABS.findIndex(tab=>tab.id===open)+by+TABS.length)%TABS.length];
    pick(next.id);
    event.currentTarget.querySelector('#tab-'+next.id).focus();
  };
  const onKeyDown=event=>{
    if(event.key==='ArrowRight')step(event,1);
    if(event.key==='ArrowLeft')step(event,-1);
  };
  return html`<div class="tabs" role="tablist" onKeyDown=${onKeyDown}>
    ${TABS.map(({id,text})=>html`<button
      key=${id}
      id=${'tab-'+id}
      type="button"
      role="tab"
      aria-selected=${String(id===open)}
      aria-controls="view"
      tabindex=${id===open?0:-1}
      onClick=${()=>pick(id)}
    >${text}</button>`)}
  </div>`;
}

export function Page({live,now,first}){
  const [view,setView]=useState(TABS.some(tab=>tab.id===first)?first:'day'),[chosen,choose]=useState(START);
  const usage=useMemo(()=>live.usage?.data&&lookup(live.usage.data),[live.usage?.data]);
  const set=useCallback(change=>{hideTip();choose(old=>({...old,...change}));},[]);
  const go=useCallback((id,change)=>{
    set(change);
    setView(id);
    // A reload opens the same tab.
    history.replaceState(null,'','#'+id);
  },[set]);
  const tab=TABS.find(item=>item.id===view),agent=chosen.agent||usage?.agents[0],day=chosen.day??midnight(now);
  return html`
    <header><h1>BranchValet usage</h1><${State} live=${live} /></header>
    ${usage&&html`<${Strip}
      usage=${usage}
      work=${live.work}
      now=${now}
      stopped=${live.state==='closed'?live.closedAt:0}
      days=${chosen.days}
      open=${()=>go('spent',{hour:null})}
      shown=${view==='spent'}
    />`}
    <nav>
      <${Tabs} open=${view} pick=${id=>go(id,{hour:null})} />
      ${usage&&tab.controls.includes('agent')&&html`<${Choice}
        title="Agent"
        list=${usage.agents}
        current=${agent}
        pick=${value=>set({agent:value,hour:null})}
      />`}
      ${tab.controls.includes('day')&&html`<${DayPicker} day=${day} now=${now} pick=${value=>set({day:value,hour:null})} />`}
    </nav>
    <div id="view" role="tabpanel" aria-labelledby=${'tab-'+view}>
      ${!usage?html`<p class="soft">Reading the records…</p>`:
        !usage.agents.length?html`<p class="soft">Nothing is recorded yet. The first run of an agent appears here when it ends.</p>`:
        html`<${tab.view} usage=${usage} chosen=${{...chosen,agent,day}} set=${set} go=${go} now=${now} />`}
    </div>
    <${Tip} />
  `;
}
function App(){
  return html`<${Page} live=${useLive()} now=${useNow(MINUTE)} first=${location.hash.slice(1)} />`;
}
// The tests load this file without a page.
if(globalThis.document?.getElementById('app'))render(html`<${App} />`,document.getElementById('app'));
