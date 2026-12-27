// Boxes and rules for a read-only screen. A row is a list of [text, tone] pieces. Every
// row is cut to its width in terminal cells, so nothing reaches the next box.
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';
import {color,fitWidth} from './dashboard.mjs';
import {clean} from './pr-model.mjs';

// Terminals disagree on how wide some characters are: emoji joined into one, skin tones and
// marks that change the one before. Without them each character has one known width.
export const plain=text=>clean(text).normalize('NFC').replace(/[\n\p{Cf}\p{Variation_Selector}\u20e3\u3099\u309a\u{1f3fb}-\u{1f3ff}]/gu,mark=>mark==='\n'?' ':'');
export const cells=row=>row.reduce((sum,[text])=>sum+stringWidth(plain(text)),0);
const paint=(text,tone)=>tone&&text?color(text,tone):text;

// Cuts the end of a row, with an ellipsis, and fills it with spaces up to width.
export function cell(row,width){
  const whole=cells(row)<=width;
  let room=whole?width:width-1,out='',last='';
  for(const [text,tone] of row){
    const all=plain(text),kept=fitWidth(all,Math.max(0,room),'');
    out+=paint(kept,tone);room-=stringWidth(kept);last=tone;
    if(kept!==all)break;
  }
  return out+(whole||width<1?'':paint('…',last))+' '.repeat(Math.max(0,room));
}
// The first version of a row that fits, or the last one.
export const choose=(width,...versions)=>versions.find(row=>cells(row)<=width)||versions.at(-1);
// For what must be read whole: more rows instead of an ellipsis.
export const wrap=(text,width)=>wrapAnsi(plain(text),Math.max(1,width),{hard:true}).split('\n');

function heading({title,tone,right},width,edge,[start,end]){
  // Without room, first the note on the right goes, then the end of the title.
  const note=right&&cells([[title],[right]])+start.length+end.length+7<=width?right:'';
  const name=cell([[title,tone]],Math.min(cells([[title]]),Math.max(1,width-start.length-end.length-4)));
  const used=start.length+end.length+stringWidth(name)+3+(note?stringWidth(plain(note))+2:0);
  return paint(start+'─',edge)+' '+name+' '+paint('─'.repeat(Math.max(0,width-used)),edge)+(note?' '+plain(note)+' ':'')+paint(end,edge);
}
export const rule=(block,width)=>width<8?cell([[block.title,block.tone]],width):heading(block,width,'90',['─','──']);

// rows fill the height. at: the column where the box starts. The borders are placed there,
// so they stay in line even when the terminal measures a character in another way.
export function box(block,rows,width,height,at){
  const edge=block.edge||'90',go=column=>at?'\x1b['+(at+column)+'G':'';
  const inside=Array.from({length:height},(_,i)=>go(0)+paint('│',edge)+' '+cell(rows[i]||[],width-4)+go(width-2)+' '+paint('│',edge));
  return [go(0)+heading(block,width,edge,['╭','─╮']),...inside,go(0)+paint('╰'+'─'.repeat(width-2)+'╯',edge)];
}

// Part of a whole, between 0 and 1.
export function bar(share,width,tone){
  const full=Math.round(Math.min(1,Math.max(0,share))*width);
  return [['█'.repeat(full),tone],['░'.repeat(width-full),'90']];
}
