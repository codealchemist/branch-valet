import {addDays,clock,date,HOUR,name,short,unit} from '../format.js';
import {html} from '../html.js';
import {Legend} from '../parts/controls.js';
import {DayChart} from '../parts/day-chart.js';
import {useSize} from '../parts/size.js';
import {tasksOfDay} from '../usage.js';

const EMPTY={total:0,parts:new Map(),runs:new Map()};

// The same numbers as the chart.
function HourTable({hours,cells,series,of,window}){
  return html`<table>
    <thead><tr>
      <th>Hour</th>
      ${series.map(item=>html`<th key=${item.key} class="n cut" title=${item.text}>${item.text}</th>`)}
      <th class="n">Total</th>
    </tr></thead>
    <tbody>
      ${hours.map((at,i)=>{
        const parts=new Map(of(cells[i]).map(part=>[part.key,part.value]));
        return cells[i].total>0&&html`<tr key=${at}>
          <td>${clock(at)}</td>
          ${series.map(({key})=>html`<td key=${key} class="n">${parts.has(key)&&unit(parts.get(key),window)}</td>`)}
          <td class="n">${unit(cells[i].total,window)}</td>
        </tr>`;
      })}
    </tbody>
  </table>`;
}

export function Day({usage,chosen,set,go}){
  const {agent,day,hour,table}=chosen,window=usage.windowOf(agent),kind=window?.window,credits=kind==='month';
  const [box,size]=useSize(),hours=[];
  // The hours by the clock of this computer: a day with a time change has 23 or 25.
  for(let at=day;at<addDays(day,1);at+=HOUR)hours.push(at);
  const all=usage.hoursOf(agent),cells=hours.map(at=>all.get(at)||EMPTY),{series,of}=tasksOfDay(cells,usage.label);
  const total=cells.reduce((sum,cell)=>sum+cell.total,0);
  const included=credits&&usage.accounts.find(item=>item.agent===agent)?.windows[0].credits?.included;
  return html`<section class="card">
    <div class="head">
      <div>
        <h2>${date(day)}</h2>
        <p class="soft small">${total?unit(total,kind)+(credits?' used':' of a '+short(kind)+' window used in total'):'No use was read'}</p>
      </div>
      <button type="button" aria-pressed=${String(table)} onClick=${()=>set({table:!table})}>Table</button>
    </div>
    <div class=${table?'panel':'panel chart'} ref=${box}>
      ${table?html`<${HourTable} hours=${hours} cells=${cells} series=${series} of=${of} window=${kind} />`:
        size.width>0&&html`<${DayChart}
          title=${'Use of '+name(agent)+' on '+date(day)}
          window=${window}
          included=${included}
          day=${day}
          hours=${hours}
          cells=${cells}
          of=${of}
          size=${size}
          picked=${hour}
          pick=${at=>go('runs',{hour:at})}
        />`}
    </div>
    ${!table&&html`<${Legend} list=${series.map(({color,text,value})=>({color,text:text+' · '+unit(value,kind)}))} />`}
  </section>`;
}
