// Mouse wheel and trackpad scrolling. While a view asks for it, the terminal
// reports the wheel itself instead of turning it into arrow keys.
const LINES=3;
export const wheelMode=on=>on?'\x1b[?1000h\x1b[?1006h':'\x1b[?1006l\x1b[?1000l';

// Wraps a key handler: wheel turns go to scroll(lines), keys to key(data), and
// clicks nowhere. A burst arrives as one chunk or cut in the middle of an event.
export function withWheel(key,scroll){
  let rest='';
  return data=>{
    let lines=0;
    const keys=(rest+data).replace(/\x1b\[<(\d+);\d+;\d+[Mm]/g,(_,code)=>{
      // 64 is the wheel up, 65 down, 66 and 67 sideways. 4, 8 and 16 are modifiers.
      const button=Number(code)&~28;
      if(button===64)lines-=LINES;
      else if(button===65)lines+=LINES;
      return '';
    });
    rest=/\x1b\[<[\d;]*$/.exec(keys)?.[0]||'';
    if(lines)scroll(lines);
    const typed=rest?keys.slice(0,-rest.length):keys;
    if(typed)return key(typed);
  };
}
