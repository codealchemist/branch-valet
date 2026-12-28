// The small ring at the top. It opens the tab with the details.
import {html} from '../html.js';
import {everyone,PERIODS,spending} from '../spending.js';
import {percent,Ring,ringText} from './ring.js';

const SIZE=76,MOST=3;

export function MiniRing({usage,days,now,open,shown}){
  const {parts}=spending(usage,everyone(usage),days,now),[,period]=PERIODS.find(([value])=>value===days);
  const top=parts.filter(part=>part.share>0).sort((a,b)=>b.share-a.share).slice(0,MOST);
  return html`<button
    type="button"
    class=${shown?'mini on':'mini'}
    aria-label=${'Where it went, '+period+': '+ringText(parts)}
    onClick=${open}
  >
    <${Ring} size=${SIZE} inner=${25} outer=${37} gap=${1.5} parts=${parts}>
      <text x=${SIZE/2} y=${SIZE/2+4} text-anchor="middle">${days===1?period:days+' d'}</text>
    <//>
    <span class="top">
      <strong>Where it went</strong>
      ${top.map(part=>html`<span key=${part.key} class="kind">
        <i class="key" style=${{background:part.color}}></i>
        <b>${percent(part.share)}</b>
        <span>${part.brief||part.text}</span>
      </span>`)}
      ${!top.length&&html`<span class="soft">No use was read</span>`}
    </span>
  </button>`;
}
