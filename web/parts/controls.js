import {addDays,date,midnight,name} from '../format.js';
import {html} from '../html.js';

// list: words, or pairs of value and text.
export function Choice({title,list,current,pick}){
  const options=list.map(item=>Array.isArray(item)?item:[item,name(item)]);
  return html`<span class="group" role="group" aria-label=${title}>
    ${options.map(([value,text])=>html`<button
      key=${value}
      type="button"
      aria-pressed=${String(value===current)}
      onClick=${()=>pick(value)}
    >${text}</button>`)}
  </span>`;
}

export function Select({title,list,current,pick}){
  return html`<select aria-label=${title} value=${current} onChange=${event=>pick(event.currentTarget.value)}>
    ${list.map(([value,text])=>html`<option key=${value} value=${value}>${text}</option>`)}
  </select>`;
}

// Picks null for today, so that the page follows the date.
export function DayPicker({day,now,pick}){
  const today=midnight(now),first=addDays(today,-29),move=days=>{
    const next=addDays(day,days);
    pick(next>=today?null:next);
  };
  return html`<span class="group" role="group" aria-label="Day">
    <button type="button" aria-label="Previous day" disabled=${day<=first} onClick=${()=>move(-1)}>‹</button>
    <button type="button" class="date" title="Go to today" onClick=${()=>pick(null)}>${date(day)}</button>
    <button type="button" aria-label="Next day" disabled=${day>=today} onClick=${()=>move(1)}>›</button>
  </span>`;
}

export function Legend({list}){
  return html`<div class="legend">
    ${list.map(({color,text})=>html`<span key=${text}><i class="key" style=${{background:color}}></i>${text}</span>`)}
  </div>`;
}
