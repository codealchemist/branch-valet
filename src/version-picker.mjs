// Sets the three numbers of a version with the arrows or by typing them. It only holds
// the choice: whoever opens it applies it with Enter.
import {color} from './dashboard.mjs';
import {compareVersions,plainVersion} from './release-plan.mjs';

const NAMES=['Major','Minor','Patch'],CELL=11,DIGITS=5;

// version: where it starts. above: the version that the new one has to be higher than.
// taken: versions that already have a tag.
export function versionPicker({version,above,taken=[]}){
  let parts=version.split('.').map(Number),field=1,before=null;
  const text=()=>parts.join('.');
  // As npm does, a higher number starts the ones to its right again.
  const set=(from,value)=>{parts=from.map((part,i)=>i===field?value:i>field&&value>from[field]?0:part);};
  function key(k){
    if(k==='\x1b[D'||k==='\x1b[C'){field=(field+(k==='\x1b[D'?2:1))%3;before=null;}
    else if(k==='\x1b[A'||k==='\x1b[B'){before=null;set(parts,Math.min(10**DIGITS-1,Math.max(0,parts[field]+(k==='\x1b[A'?1:-1))));}
    else if(/^\d+$/.test(k)){
      // The first digit replaces the number, and the next ones follow it.
      before||={parts,typed:''};
      before.typed=(before.typed+k).slice(0,DIGITS);set(before.parts,Number(before.typed));
    }else if(k==='\x7f'||k==='\b'){
      before||={parts,typed:String(parts[field])};
      before.typed=before.typed.slice(0,-1);set(before.parts,Number(before.typed));
    }else return false;
    return true;
  }
  // Why this version cannot be used, or ''.
  function problem(){
    if(text()===version)return 'This is the version it has now.';
    if(plainVersion(above)&&compareVersions(text(),above)<=0)return 'It has to be higher than v'+above+', the last one.';
    return taken.includes(text())?'v'+text()+' already has a tag on GitHub.':'';
  }
  function lines(){
    const row=cells=>cells.map((cell,i)=>{
      const left=Math.floor((CELL-cell.length)/2),wide=' '.repeat(left)+cell+' '.repeat(CELL-cell.length-left);
      return i===field?color(wide,cell===String(parts[i])?'30;103':'1;33'):wide;
    }).join(' ');
    const arrow=sign=>row(NAMES.map((_,i)=>i===field?sign:''));
    return [row(NAMES),arrow('▲'),row(parts.map(String)),arrow('▼'),'','v'+version+' → '+color('v'+text(),problem()?'1;31':'1;32'),...(problem()&&text()!==version?[color(problem(),'31')]:[])];
  }
  return {key,lines,problem,text};
}
