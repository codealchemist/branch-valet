// One tooltip for the whole page.
import {useEffect,useLayoutEffect,useRef,useState} from 'preact/hooks';
import {html} from '../html.js';

let show=()=>{};
export const hideTip=()=>show(null);

// rows: color, value and text.
export function withTip(title,rows=[]){
  const open=event=>{
    const box=event.currentTarget.getBoundingClientRect();
    show({title,rows,x:event.clientX||box.left+box.width/2,y:event.clientY||box.top});
  };
  return {onPointerMove:open,onPointerLeave:hideTip,onFocus:open,onBlur:hideTip};
}

export function Tip(){
  const [tip,set]=useState(null),box=useRef();
  useEffect(()=>{
    const onKey=event=>event.key==='Escape'&&hideTip();
    show=set;
    addEventListener('keydown',onKey);
    return ()=>{show=()=>{};removeEventListener('keydown',onKey);};
  },[]);
  // Next to the pointer, and inside the window.
  useLayoutEffect(()=>{
    if(!tip)return;
    const {offsetWidth:width,offsetHeight:height,style}=box.current,below=tip.y+18;
    style.left=Math.max(8,Math.min(innerWidth-width-8,tip.x+14))+'px';
    style.top=(below+height>innerHeight?Math.max(8,tip.y-height-12):below)+'px';
  },[tip]);
  return tip&&html`<div id="tip" role="tooltip" ref=${box}>
    <div>${tip.title}</div>
    ${tip.rows.map(([color,value,text])=>html`<div key=${text}>
      <i style=${{background:color}}></i><b>${value}</b><span class="soft">${text}</span>
    </div>`)}
  </div>`;
}
