import {addDays,midnight,name,stamp,unit} from '../format.js';
import {html} from '../html.js';
import {Choice,Legend,Select} from '../parts/controls.js';
import {RunTable,TokenCells} from '../parts/run-table.js';
import {withTip} from '../parts/tip.js';
import {kind} from '../usage.js';

const KINDS=[
  {text:'Development',color:'var(--s1)'},
  {text:'Review',color:'var(--s2)'},
  {text:'Fixes',color:'var(--s3)'},
  {text:'Other',color:'var(--rest)'}
];
const COLUMNS=[
  {key:'title',text:'Work'},
  {text:'State'},
  {key:'last',text:'Last run'},
  {key:'count',text:'Runs',number:true},
  {key:'fresh',text:'New',number:true},
  {key:'cached',text:'Cached',number:true},
  {key:'output',text:'Written',number:true},
  {key:'window',text:'Used of 5 hours (est.)',number:true},
  {text:'Where it went'}
];
const RANGES=[[1,'Today'],[7,'7 days'],[30,'30 days'],[90,'90 days']];
const STATES=[['all','Any state'],['open','Open'],['merged','Merged'],['closed','Closed']];

// The issues and PRs with runs that pass the filters, with their totals.
export function taskRows(usage,{range,who,state,repo,text,sort,down},now){
  const since=addDays(midnight(now),1-range),found=new Map(),wanted=text.trim().toLowerCase();
  for(const run of usage.runs.values()){
    if(run.ended<since||who!=='all'&&run.agent!==who)continue;
    const key=run.task||'none',task=usage.tasks[key];
    if(state!=='all'&&task?.state!==state||repo!=='all'&&task?.repo!==repo)continue;
    const words=[usage.label(key),...(task?.pulls||[]).map(number=>'#'+number)].join(' ').toLowerCase();
    if(!words.includes(wanted))continue;
    if(!found.has(key))found.set(key,{key,task,runs:[]});
    found.get(key).runs.push(run);
  }
  return [...found.values()].map(row=>{
    const use={},parts={},sum={input:0,cacheRead:0,cacheWrite:0,output:0};
    for(const run of row.runs){
      const value=run.used[usage.windowOf(run.agent)?.window];
      if(value!==undefined)use[run.agent]=(use[run.agent]||0)+value;
      if(value!==undefined&&run.agent!=='copilot'){
        const group=KINDS.some(item=>item.text===kind(run))?kind(run):'Other';
        parts[group]=(parts[group]||0)+value;
      }
      if(run.tokens)for(const item in sum)sum[item]+=run.tokens[item];
    }
    return {
      ...row,use,parts,
      tokens:row.runs.some(run=>run.tokens)?sum:null,
      complete:row.runs.every(run=>run.agent==='copilot'||run.complete),
      failed:row.runs.filter(run=>!run.ok).length,
      // What the columns sort by.
      title:row.task?.number||0,
      last:Math.max(...row.runs.map(run=>run.ended)),
      count:row.runs.length,
      fresh:sum.input+sum.cacheWrite,
      cached:sum.cacheRead,
      output:sum.output,
      window:(use.claude||0)+(use.codex||0)
    };
  }).sort((a,b)=>(down?-1:1)*(a[sort]-b[sort]));
}

function Head({sort,down,set}){
  const pick=key=>set(sort===key?{down:!down}:{sort:key,down:true});
  return html`<thead><tr>
    ${COLUMNS.map(({key,text,number})=>{
      const on=key&&sort===key;
      return html`<th key=${text} class=${number?'n':''} aria-sort=${on?down?'descending':'ascending':undefined}>
        ${key?html`<button type="button" onClick=${()=>pick(key)}>${text}${on&&(down?' ↓':' ↑')}</button>`:text}
      </th>`;
    })}
  </tr></thead>`;
}

function Split({parts}){
  const sum=Object.values(parts).reduce((total,value)=>total+value,0);
  if(!sum)return null;
  const list=KINDS.filter(({text})=>parts[text]>0).map(item=>({...item,share:Math.round(parts[item.text]/sum*100)+'%'}));
  return html`<div
    class="split"
    tabindex="0"
    role="img"
    aria-label=${list.map(({text,share})=>text+' '+share).join(', ')}
    ...${withTip('Where it went',list.map(({color,share,text})=>[color,share,text]))}
  >
    ${list.map(({text,color})=>html`<i key=${text} style=${{background:color,flex:parts[text]+' 0 0'}}></i>`)}
  </div>`;
}

function Row({row,usage,open,toggle}){
  const {key,task,use}=row,label=usage.label(key);
  const about=[
    usage.repos.length>1&&task?.repo,
    task?.pulls.length>0&&'PR '+task.pulls.map(number=>'#'+number).join(', '),
    key==='none'&&'Choosing an agent and writing drafts'
  ].filter(Boolean).join(' · ');
  const used=usage.agents.filter(agent=>use[agent]!==undefined);
  return html`
    <tr>
      <td class="w">
        <button type="button" aria-expanded=${String(open)} onClick=${toggle}>${open?'▾ ':'▸ '}${label}</button>
        <div class="soft small">
          ${about}${' '}
          ${/^https:\/\/github\.com\//.test(task?.url)&&html`<a href=${task.url} target="_blank" rel="noreferrer">GitHub</a>`}
        </div>
      </td>
      <td>${task&&(task.state?name(task.state):'Unknown')}</td>
      <td class="date">${stamp(row.last)}</td>
      <td class="n">${row.count}${row.failed>0&&html`<div class="soft small">${row.failed} failed</div>`}</td>
      <${TokenCells} tokens=${row.tokens} complete=${row.complete} />
      <td class="n">
        ${used.length?used.map(agent=>html`<div key=${agent}>${name(agent)} ${unit(use[agent],usage.windowOf(agent).window)}</div>`):'?'}
      </td>
      <td><${Split} parts=${row.parts} /></td>
    </tr>
    ${open&&html`<tr class="sub">
      <td colspan=${COLUMNS.length}><${RunTable} usage=${usage} list=${row.runs} /></td>
    </tr>`}
  `;
}

function Filters({usage,chosen,set}){
  const {range,state,who,repo,text}=chosen;
  return html`<div class="row filters">
    <${Choice} title="Dates" list=${RANGES} current=${range} pick=${value=>set({range:value})} />
    <${Select} title="State" list=${STATES} current=${state} pick=${value=>set({state:value})} />
    <${Select}
      title="Agent"
      list=${[['all','Any agent'],...usage.agents.map(agent=>[agent,name(agent)])]}
      current=${who}
      pick=${value=>set({who:value})}
    />
    ${usage.repos.length>1&&html`<${Select}
      title="Repository"
      list=${[['all','All repositories'],...usage.repos.map(item=>[item,item])]}
      current=${repo}
      pick=${value=>set({repo:value})}
    />`}
    <input
      type="search"
      placeholder="Number or title"
      aria-label="Search"
      value=${text}
      onInput=${event=>set({text:event.currentTarget.value})}
    />
  </div>`;
}

export function Tasks({usage,chosen,set,now}){
  const {open}=chosen,rows=taskRows(usage,chosen,now);
  const toggle=key=>set({open:open.includes(key)?open.filter(item=>item!==key):[...open,key]});
  return html`
    <${Filters} usage=${usage} chosen=${chosen} set=${set} />
    <section class="card">
      <div class="head">
        <p class="soft">${rows.length} ${rows.length===1?'issue or PR':'issues and PRs'} with runs in these dates</p>
        <${Legend} list=${KINDS} />
      </div>
      <div class="panel">
        ${rows.length?html`<table>
          <${Head} ...${chosen} set=${set} />
          <tbody>
            ${rows.map(row=>html`<${Row}
              key=${row.key}
              row=${row}
              usage=${usage}
              open=${open.includes(row.key)}
              toggle=${()=>toggle(row.key)}
            />`)}
          </tbody>
        </table>`:html`<p class="soft">Nothing matches.</p>`}
      </div>
    </section>
    <p class="soft small note">
      Tokens are what the tools reported. The window is an estimate from the rise between two readings: 100% is one whole 5-hour window of that account. Work on a PR counts for its issue.
    </p>
  `;
}
