import {color} from './dashboard.mjs';
import {clean} from './pr-model.mjs';

const lock=[
  '        .-------.        ',
  "     .-'         '-.     ",
  "   .'     .---.     '.   ",
  '  /      /     \\      \\  ',
  ' |       |     |       | ',
  ' |     .-+-----+-.     | ',
  ' |     |    O    |     | ',
  ' |     |    |    |     | ',
  "  \\    '---------'    /  ",
  "   '.               .'   ",
  "     '-._________.-'     "
];

export function securityScreen(number,stage,width,height,now=Date.now()){
  width=Math.max(1,width);height=Math.max(1,height);
  const tick=Math.floor(now/150);
  const status=clean(stage).replace(/\s+/g,' ').trim();
  const artHeight=height-3;
  const art=artHeight>=lock.length&&width>=25?lock:artHeight>=1?['( [#] )']:[];
  const center=text=>' '.repeat(Math.max(0,Math.floor((width-text.length)/2)))+text.slice(0,width);
  const out=[color(center('Security check · PR #'+number),'1;92')];
  if(art.length){
    const margin=Math.max(0,Math.floor((artHeight-art.length)/2));
    out.push(...Array(margin).fill(''));
    art.forEach((row,y)=>{
      const side=Math.min(12,Math.max(0,Math.floor((width-row.length)/2)-1));
      const rain=offset=>Array.from({length:side},(_,i)=>{
        const step=(y-tick+(i+offset)*7)%11;
        return Math.abs(step)<3?String((i+y+offset+tick)%2):' ';
      }).join('');
      const pad=' '.repeat(Math.max(0,Math.floor((width-row.length-2*side)/2)));
      out.push(pad+color(rain(0),'32')+color(row,y===tick%art.length?'1;97':'92')+color(rain(3),'32'));
    });
  }
  out.push(color(center('|/-\\'[tick%4]+' '+status),'1;92'));
  if(height>=3)out.push(color(center('Esc · Return to console'),'90'));
  return (height===1?out.slice(-1):out.slice(0,height)).join('\n');
}
