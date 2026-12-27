// A day of one agent: how its window filled, and which tasks used it in each hour.
import {clock,compact,HOUR,unit} from '../format.js';
import {html} from '../html.js';
import {withTip} from './tip.js';
import {windowLine} from './window-line.js';

const LEFT=44,RIGHT=12,TOP=26,GAP=40,BOTTOM=24;

function nice(most){
  const step=10**Math.floor(Math.log10(most||1));
  return [1,2,5,10].map(n=>n*step).find(value=>value>=most);
}

function Grid({y,text,width}){
  return html`<g>
    <line x1=${LEFT} x2=${width-RIGHT} y1=${y} y2=${y} stroke="var(--grid)" />
    <text x=${LEFT-8} y=${y+4} text-anchor="end">${text}</text>
  </g>`;
}

// One bar with a part for each task. Only its top is round.
function Bar({parts,left,wide,base,tall}){
  let y=base;
  return parts.map((part,i)=>{
    const full=tall(part.value),gap=i?2:0,height=Math.max(1,full-gap);
    const r=i===parts.length-1?Math.min(4,height):0,top=y-gap-height;
    y-=full;
    const path='M'+left+' '+(top+height)+'V'+(top+r)+'q0 '+-r+' '+r+' '+-r+'h'+(wide-2*r)+'q'+r+' 0 '+r+' '+r+'V'+(top+height)+'Z';
    return html`<path key=${part.key} d=${path} fill=${part.color} />`;
  });
}

export function DayChart({title,window,included,day,hours,cells,of,size,picked,pick}){
  const credits=window?.window==='month',start=day,end=hours.at(-1)+HOUR;
  const width=Math.max(440,size.width),height=Math.max(230,size.height),plot=(height-TOP-GAP-BOTTOM)/2;
  const x=at=>LEFT+(width-LEFT-RIGHT)*(at-start)/(end-start),base=TOP+plot+GAP+plot;

  const points=window?.points||[],full=credits?included||nice(Math.max(...points.map(point=>point[1]))):100;
  const yFull=value=>TOP+plot*(1-Math.min(value,full)/full);
  const line=windowLine({points,window:window?.window,start,end,x,y:yFull});

  const peak=Math.max(...cells.map(cell=>cell.total)),most=nice(peak),tall=value=>plot*value/most;
  const wide=Math.max(4,Math.min(24,(width-LEFT-RIGHT)/hours.length-8)),middle=at=>(x(at)+x(at+HOUR))/2;
  const span=credits?'Credits used this month':'Used of the '+(window?.window===300?'5-hour ':'')+'window';

  return html`<svg width=${width} height=${height} viewBox=${'0 0 '+width+' '+height} role="group" aria-label=${title}>
    <text class="title" x=${LEFT} y="12">${span}</text>
    ${[0,.5,1].map(part=>html`<${Grid}
      key=${part}
      width=${width}
      y=${yFull(full*part)}
      text=${credits?compact(full*part):full*part+'%'}
    />`)}
    ${line?html`
      ${line.resets.map(at=>html`<g key=${at}>
        <line x1=${x(at)} x2=${x(at)} y1=${TOP} y2=${TOP+plot} stroke="var(--axis)" />
        ${at>start&&at<end-HOUR&&html`<text x=${x(at)+4} y=${TOP+9}>reset</text>`}
      </g>`)}
      <path d=${line.area} fill="var(--s1)" opacity=".1" />
      <path class="line" d=${line.line} />
    `:html`<text x=${(LEFT+width-RIGHT)/2} y=${TOP+plot/2} text-anchor="middle">No reading on this day</text>`}

    <text class="title" x=${LEFT} y=${TOP+plot+GAP-10}>${credits?'Credits used in each hour, by task':'Used in each hour, by task'}</text>
    ${(peak>0?[0,.5,1]:[0]).map(part=>html`<${Grid}
      key=${part}
      width=${width}
      y=${base-plot*part}
      text=${credits?compact(most*part):+(most*part).toPrecision(3)+'%'}
    />`)}
    ${hours.map((at,i)=>{
      const parts=of(cells[i]),hour=new Date(at).getHours();
      const text=clock(at)+' to '+clock(at+HOUR)+', '+unit(cells[i].total,window?.window)+' used';
      const onKeyDown=event=>{
        if(!['Enter',' '].includes(event.key))return;
        event.preventDefault();
        pick(at);
      };
      return html`<g key=${at}>
        <${Bar} parts=${parts} left=${middle(at)-wide/2} wide=${wide} base=${base} tall=${tall} />
        ${hour%2===0&&html`<text x=${middle(at)} y=${base+16} text-anchor="middle">${String(hour).padStart(2,'0')}</text>`}
        <rect
          class=${'hit'+(picked===at?' on':'')}
          x=${x(at)}
          y=${TOP}
          width=${x(at+HOUR)-x(at)}
          height=${base-TOP}
          tabindex="0"
          role="button"
          aria-label=${text}
          onClick=${()=>pick(at)}
          onKeyDown=${onKeyDown}
          ...${withTip(text,parts.map(part=>[part.color,unit(part.value,window?.window),part.text]))}
        />
      </g>`;
    })}
    <line x1=${LEFT} x2=${width-RIGHT} y1=${base} y2=${base} stroke="var(--axis)" />
  </svg>`;
}
