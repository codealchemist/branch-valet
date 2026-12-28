import {compact,name} from '../format.js';
import {html} from '../html.js';
import {Choice} from '../parts/controls.js';
import {percent,Ring,ringText} from '../parts/ring.js';
import {useSize} from '../parts/size.js';
import {withTip} from '../parts/tip.js';
import {everyone,measured,PERIODS,spending} from '../spending.js';

const LARGEST=440,SMALLEST=200,LABEL=.055;

// Windows of 5 hours, or credits.
function amount(value,credits){
  if(credits)return Math.round(value).toLocaleString('en-US');
  const windows=value/100;
  return windows<9.95?windows.toFixed(1):Math.round(windows).toLocaleString('en-US');
}

function Shares({parts,size}){
  let at=0;
  return parts.map(part=>{
    const angle=(at+part.share/2)*Math.PI*2;
    at+=part.share;
    return part.share>=LABEL&&html`<text
      key=${part.key}
      class=${'share '+part.key}
      x=${size/2+size*.39*Math.sin(angle)}
      y=${size/2-size*.39*Math.cos(angle)+5}
      text-anchor="middle"
    >${percent(part.share)}</text>`;
  });
}

function Table({parts,agents,credits}){
  const most=Math.max(...parts.map(part=>part.share),.01);
  return html`<table>
    <thead><tr>
      <th>What it was for</th>
      <th class="n">Share</th>
      <th></th>
      ${agents.map(agent=>html`<th key=${agent} class="n">${name(agent)}</th>`)}
      <th class="n">Runs</th>
      <th class="n">Written</th>
    </tr></thead>
    <tbody>
      ${parts.map(part=>html`<tr key=${part.key}>
        <td title=${part.about}><i class="key" style=${{background:part.color}}></i>${part.text}</td>
        <td class="n"><b>${percent(part.share)}</b></td>
        <td class="bar"><i style=${{width:part.share/most*100+'%',background:part.color}}></i></td>
        ${agents.map(agent=>html`<td key=${agent} class="n">${part.by[agent]?amount(part.by[agent],credits):'–'}</td>`)}
        <td class="n">${part.runs||'–'}</td>
        <td class="n">${part.output?compact(part.output):'–'}</td>
      </tr>`)}
    </tbody>
  </table>`;
}

function Period({text,parts,on,pick}){
  return html`<button type="button" class="period" aria-pressed=${String(on)} aria-label=${text+': '+ringText(parts)} onClick=${pick}>
    <span>${text}</span>
    <span class="stack">
      ${parts.filter(part=>part.share>0).map(part=>html`<i
        key=${part.key}
        style=${{background:part.color,flex:part.share+' 0 0'}}
        ...${withTip(text,[[part.color,percent(part.share),part.text]])}
      ></i>`)}
    </span>
  </button>`;
}

export function Spent({usage,chosen,set,now}){
  const {days}=chosen,who=chosen.spentBy||everyone(usage),credits=who==='copilot',[box,space]=useSize();
  const {agents,total,parts}=spending(usage,who,days,now),both=measured(usage);
  const size=Math.max(SMALLEST,Math.min(space.width,space.height,LARGEST)),title=PERIODS.find(([value])=>value===days)[1];
  const choices=[...(both.length>1?[['all',both.map(name).join(' and ')]]:[]),...usage.agents.map(agent=>[agent,name(agent)])];
  return html`
    <div class="row filters">
      <${Choice} title="Dates" list=${PERIODS} current=${days} pick=${value=>set({days:value})} />
      <${Choice} title="Agent" list=${choices} current=${who} pick=${value=>set({spentBy:value})} />
    </div>
    <section class="card spent">
      <div class="wheel" ref=${box}>
        ${space.width>0&&html`<${Ring}
          size=${size}
          inner=${size*.31}
          outer=${size*.47}
          gap=${2.5}
          parts=${parts}
          title=${title}
          label=${title+': '+ringText(parts)}
        >
          <${Shares} parts=${parts} size=${size} />
          <text class="total" x=${size/2} y=${size/2+6} text-anchor="middle">${amount(total,credits)}</text>
          <text class="unit" x=${size/2} y=${size/2+28} text-anchor="middle">${credits?'credits':'windows of 5 hours'}</text>
        <//>`}
      </div>
      <div class="panel">
        <${Table} parts=${parts} agents=${agents} credits=${credits} />
        <h2>The four periods</h2>
        ${PERIODS.map(([value,text])=>html`<${Period}
          key=${value}
          text=${text}
          parts=${spending(usage,who,value,now).parts}
          on=${value===days}
          pick=${()=>set({days:value})}
        />`)}
      </div>
    </section>
    <p class="soft small note">
      Estimates from the rise between two readings. Discussions report no tokens, so theirs is what rose while one was open.
    </p>
  `;
}
