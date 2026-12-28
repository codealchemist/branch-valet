// A ring with one part for each kind of work. It starts at the top, clockwise.
import {html} from '../html.js';
import {withTip} from './tip.js';

const FULL=Math.PI*2;

export const percent=share=>share>0&&share<.01?'<1%':Math.round(share*100)+'%';

function arc(center,inner,outer,from,to){
  const point=(radius,angle)=>(center+radius*Math.sin(angle)).toFixed(2)+' '+(center-radius*Math.cos(angle)).toFixed(2);
  const large=to-from>Math.PI?1:0;
  return [
    'M'+point(outer,from),
    'A'+[outer,outer,0,large,1].join(' ')+' '+point(outer,to),
    'L'+point(inner,to),
    'A'+[inner,inner,0,large,0].join(' ')+' '+point(inner,from),
    'Z'
  ].join('');
}

// title: of the tooltips. Without it there are none. children: what is written on the ring.
export function Ring({size,inner,outer,gap,parts,title,label,children}){
  const center=size/2,shown=parts.filter(part=>part.share>0),space=shown.length>1?gap/(inner+outer):0;
  let at=0;
  return html`<svg width=${size} height=${size} viewBox=${'0 0 '+size+' '+size} role="img" aria-label=${label}>
    ${!shown.length&&html`<circle cx=${center} cy=${center} r=${(inner+outer)/2} fill="none" stroke="var(--h0)" stroke-width=${outer-inner} />`}
    ${shown.map(part=>{
      const from=at,to=at+part.share*FULL,pad=Math.min(space,(to-from)/3);
      at=to;
      // A whole turn would start and end at the same point.
      const end=Math.min(to-pad,from+FULL-.001);
      return html`<path
        key=${part.key}
        d=${arc(center,inner,outer,from+pad,end)}
        fill=${part.color}
        ...${title&&withTip(title,[[part.color,percent(part.share),part.text]])}
      />`;
    })}
    ${children}
  </svg>`;
}
export const ringText=parts=>parts.filter(part=>part.share>0).map(part=>part.text+' '+percent(part.share)).join(', ')||'No use was read';
