import {addDays,date,HOUR,midnight,short,unit} from '../format.js';
import {html} from '../html.js';
import {Legend} from '../parts/controls.js';
import {withTip} from '../parts/tip.js';

const HOURS=Array.from({length:24},(_,hour)=>hour);
const two=hour=>String(hour).padStart(2,'0');

function Row({day,cells,window,steps,picked,open}){
  const values=Array(24).fill(0);
  // Two hours can have the same number in a day with a time change.
  for(let at=day;at<addDays(day,1);at+=HOUR)values[new Date(at).getHours()]+=cells.get(at)?.total||0;
  const total=values.reduce((sum,value)=>sum+value,0);
  const color=value=>'var(--h'+(1+steps.filter(step=>value>=step).length)+')';
  return html`
    <button type="button" class=${picked?'day on':'day'} onClick=${()=>open('day',day,null)}>${date(day)}</button>
    ${values.map((value,hour)=>{
      const text=date(day)+' '+two(hour)+':00, '+unit(value,window)+' used';
      return html`<button
        key=${hour}
        type="button"
        tabindex=${value?0:-1}
        aria-label=${text}
        style=${value?{background:color(value)}:{}}
        onClick=${()=>value?open('runs',day,new Date(day).setHours(hour)):open('day',day,null)}
        ...${withTip(text)}
      ></button>`;
    })}
    <span class="sum">${total>0&&unit(total,window).replace(' credits','')}</span>
  `;
}

export function Month({usage,chosen,go,now}){
  const {agent,day}=chosen,window=usage.windowOf(agent)?.window,credits=window==='month';
  const steps=credits?[5,25,75,200]:[2,5,10,25],today=midnight(now),sign=credits?'':'%';
  const days=Array.from({length:30},(_,i)=>addDays(today,-i));
  const open=(view,at,hour)=>go(view,{day:at===today?null:at,hour});
  const legend=[0,...steps].map((step,i)=>({
    color:'var(--h'+(i+1)+')',
    text:(i<steps.length?step+' to '+steps[i]:'over '+step)+sign
  }));
  return html`<section class="card">
    <div class="head">
      <div>
        <h2>Last 30 days</h2>
        <p class="soft small">
          ${credits?'Credits':'How much of a '+short(window)+' window was'} used in each hour, and in the whole day at the right. Pick a day or an hour to open it.
        </p>
      </div>
      <${Legend} list=${legend} />
    </div>
    <div class="panel">
      <div class="heat">
        <span></span>
        ${HOURS.map(hour=>html`<span key=${hour} class="hour">${hour%3===0&&two(hour)}</span>`)}
        <span class="sum">Day</span>
        ${days.map(at=>html`<${Row}
          key=${at}
          day=${at}
          cells=${usage.hoursOf(agent)}
          window=${window}
          steps=${steps}
          picked=${at===day}
          open=${open}
        />`)}
      </div>
    </div>
  </section>`;
}
