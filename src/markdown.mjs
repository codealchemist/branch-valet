import {stripVTControlCharacters} from 'node:util';
import {marked} from 'marked';
import wrapAnsi from 'wrap-ansi';
import widthOf from 'string-width';
import {color} from './dashboard.mjs';

// Strip terminal commands before parsing. Only the dashboard may add styling.
function safe(value){
  return stripVTControlCharacters(String(value??'')).replace(/\r\n?/g,'\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'');
}
function wrap(text,width,literal=false){
  return wrapAnsi(text.replaceAll('\t','    '),width,{hard:true,trim:!literal,wordWrap:!literal}).split('\n');
}
// Plain prose wrapped between words.
export const textLines=(value,width)=>wrap(safe(value),Math.max(1,width));
export function literalLines(value,width){
  return wrap(safe(value),Math.max(1,width),true);
}

function inline(tokens,style=''){
  return tokens.map(t=>{
    const text=t.text??t.raw;
    switch(t.type){
      case 'strong':return inline(t.tokens,style?style+';1':'1');
      case 'em':return inline(t.tokens,style?style+';3':'3');
      case 'del':return inline(t.tokens,'9;90');
      case 'codespan':return color(text,'33');
      case 'br':return '\n';
      case 'link':case 'image':{
        const label=t.tokens?inline(t.tokens):text;
        const url=color(t.href,'4;36');
        return !label||text===t.href?url:label+' ('+url+')';
      }
      default:return style?color(text,style):text;
    }
  }).join('');
}

function table(t,width){
  const rows=[t.header,...t.rows].map((row,r)=>row.map(cell=>inline(cell.tokens,r?'':'1;36')));
  const sizes=rows[0].map((_,i)=>rows.reduce((max,row)=>Math.max(max,widthOf(row[i])),1));
  const budget=width-3*(sizes.length-1);
  if(budget<sizes.length*5){
    return rows.slice(1).flatMap(row=>row.flatMap((value,i)=>wrap(rows[0][i]+' · '+value,width)));
  }
  // Share spare space among long columns after short cells have fitted.
  let remaining=budget;
  for(const [k,i] of sizes.map((_,i)=>i).sort((a,b)=>sizes[a]-sizes[b]).entries()){
    sizes[i]=Math.min(sizes[i],Math.floor(remaining/(sizes.length-k)));
    remaining-=sizes[i];
  }
  const lines=[];
  rows.forEach((row,r)=>{
    const cells=row.map((text,i)=>wrap(text,sizes[i]));
    for(let j=0;j<Math.max(...cells.map(c=>c.length));j++){
      lines.push(cells.map((cell,i)=>{
        const value=cell[j]||'',pad=' '.repeat(Math.max(0,sizes[i]-widthOf(value)));
        return t.align[i]==='right'?pad+value:value+pad;
      }).join(color(' │ ','90')));
    }
    if(!r)lines.push(color(sizes.map(n=>'─'.repeat(n)).join('─┼─'),'90'));
  });
  return lines;
}

function blocks(tokens,width){
  const lines=[];
  function indent(prefix,render,repeat=false){
    const size=widthOf(prefix);
    if(size>=width)return render(width);
    return render(width-size).map((line,i)=>(!i||repeat?prefix:' '.repeat(size))+line);
  }
  for(const t of tokens){
    switch(t.type){
      case 'space':if(lines.length&&lines.at(-1))lines.push('');break;
      case 'checkbox':break;
      case 'heading':
        lines.push(...wrap(color(t.depth===1?'◆ ':'▸ ','1;36')+inline(t.tokens,'1;36'),width));
        break;
      case 'hr':lines.push(color('─'.repeat(width),'90'));break;
      case 'blockquote':
        lines.push(...indent(color('│ ','36'),w=>blocks(t.tokens,w),true));
        break;
      case 'list':
        t.items.forEach((item,i)=>{
          const marker=item.task?(item.checked?color('☑ ','32'):'☐ '):t.ordered?(t.start+i)+'. ':color('• ','36');
          lines.push(...indent(marker,w=>blocks(item.tokens,w)));
        });
        break;
      case 'code':
        if(t.lang)lines.push(...wrap(color(t.lang,'90'),width));
        lines.push(...indent(color('┃ ','90'),w=>wrap(t.text,w,true).map(line=>color(line,'33')),true));
        break;
      case 'table':lines.push(...table(t,width));break;
      default:lines.push(...wrap(t.tokens?inline(t.tokens):t.text??t.raw,width));
    }
  }
  return lines;
}

// The dashboards repaint on every metrics tick and keypress.
const cache=new Map();
export function markdown(value,width){
  width=Math.max(1,width);
  const key=width+'\n'+value;
  if(cache.has(key))return cache.get(key);
  const source=safe(value);
  let lines;
  try{lines=blocks(marked.lexer(source,{gfm:true}),width);}
  catch{lines=literalLines(source,width);}
  if(cache.size>=32)cache.delete(cache.keys().next().value);
  cache.set(key,lines);
  return lines;
}
