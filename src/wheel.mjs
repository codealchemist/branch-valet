// Mouse wheel and trackpad scrolling. While a view asks for it, the terminal
// reports the wheel itself instead of turning it into arrow keys.
const LINES=3;
export const wheelMode=on=>on?'\x1b[?1000h\x1b[?1006h':'\x1b[?1006l\x1b[?1000l';
// A list moves one row for each turn that scrolls a text by several lines.
export const wheelRows=lines=>Math.round(lines/LINES);

// Wraps a key handler: wheel turns go to scroll(lines, row), keys to key(data),
// and clicks nowhere. row is the screen row under the pointer, from 1. A burst
// arrives as one chunk or cut in the middle of an event.
export function withWheel(key,scroll){
  let rest='',timer;
  return data=>{
    clearTimeout(timer);
    let lines=0,row,mouse=false;
    const keys=(rest+data).replace(/\x1b\[<(\d+);\d+;(\d+)[Mm]/g,(_,code,y)=>{
      mouse=true;
      // 64 is the wheel up, 65 down, 66 and 67 sideways. 4, 8 and 16 are modifiers.
      const button=Number(code)&~28;
      if(button===64||button===65){lines+=button===64?-LINES:LINES;row=Number(y);}
      return '';
    });
    rest=(mouse?/\x1b(?:\[(?:<[\d;]*)?)?$/:/\x1b\[<[\d;]*$/).exec(keys)?.[0]||'';
    // After mouse events, a lone Esc is either the key or the start of a cut event.
    if(rest==='\x1b')timer=setTimeout(()=>{rest='';key('\x1b');},50);
    if(lines)scroll(lines,row);
    const typed=rest?keys.slice(0,-rest.length):keys;
    if(typed)return key(typed);
  };
}
