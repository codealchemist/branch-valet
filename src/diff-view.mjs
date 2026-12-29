// Readable terminal diffs: one header per file, line numbers, tinted changes
// and the changed part of an edited line emphasized. Nothing security-relevant
// is hidden: file modes, renames and unknown metadata always stay visible.
import stringWidth from 'string-width';
import {color} from './dashboard.mjs';
import {literalLines} from './markdown.mjs';
import {clean} from './pr-model.mjs';

const TINT={'+':'38;5;255;48;5;22','-':'38;5;255;48;5;52'};
const STRONG={'+':'1;38;5;255;48;5;28','-':'1;38;5;255;48;5;124'};
const cellsOf=char=>char>=' '&&char<='~'?1:stringWidth(char);

// Diff output made safe for the terminal, with tabs kept as indentation.
export const diffText=raw=>clean(String(raw??'').replaceAll('\t','    '));

export function parseDiff(text){
  const files=[];
  let file,hunk,oldLeft=0,newLeft=0,oldLine=0,newLine=0;
  const open=path=>{file={path,notes:[],hunks:[],added:0,removed:0};files.push(file);};
  for(const line of String(text).replace(/\n$/,'').split('\n')){
    // Hunk counts decide what is content, so a removed "-- x" is never a header.
    if(oldLeft>0||newLeft>0){
      const sign=line[0]||' ';
      if('+- '.includes(sign)){
        const row={sign,text:line.slice(1),number:sign==='-'?oldLine:newLine};
        if(sign!=='+'){oldLeft--;oldLine++;}
        if(sign!=='-'){newLeft--;newLine++;}
        if(sign==='+')file.added++;
        if(sign==='-')file.removed++;
        hunk.rows.push(row);
        continue;
      }
      if(sign==='\\'){hunk.rows.push({sign:'\\',text:line.slice(2)});continue;}
      oldLeft=newLeft=0;
    }
    if(line.startsWith('diff --git ')){
      open(/ b\/(.+)$/.exec(line)?.[1]||line.slice(11));
      hunk=null;continue;
    }
    if(!file)open('');
    const at=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    if(at){
      oldLine=Number(at[1]);newLine=Number(at[3]);
      oldLeft=Number(at[2]??1);newLeft=Number(at[4]??1);
      hunk={line:newLeft?newLine:oldLine,context:at[5],rows:[]};
      file.hunks.push(hunk);continue;
    }
    if(line.startsWith('\\')&&hunk){hunk.rows.push({sign:'\\',text:line.slice(2)});continue;}
    if(!hunk&&file.path&&/^(index |--- |\+\+\+ )/.test(line))continue;
    file.notes.push(line);
  }
  return files;
}

// Marks the differing middle of removed/added pairs that share most of their text.
function emphasize(rows){
  for(let i=0;i<rows.length;){
    let mid=i;while(rows[mid]?.sign==='-')mid++;
    let end=mid;while(rows[end]?.sign==='+')end++;
    if(mid>i&&mid-i===end-mid){
      for(let j=0;j<mid-i;j++){
        const before=[...rows[i+j].text],after=[...rows[mid+j].text],shortest=Math.min(before.length,after.length);
        let head=0,tail=0;
        while(head<shortest&&before[head]===after[head])head++;
        while(tail<shortest-head&&before.at(-1-tail)===after.at(-1-tail))tail++;
        if((head+tail)*2<shortest)continue;
        rows[i+j].strong=[head,before.length-tail];
        rows[mid+j].strong=[head,after.length-tail];
      }
    }
    i=Math.max(end,i+1);
  }
}

function contentLines(row,digits,width){
  const gutter=digits+3,room=Math.max(1,width-gutter);
  const tone=TINT[row.sign],out=[];
  let run='',strong=false,line='',cells=0;
  const flush=()=>{if(run)line+=tone?color(run,strong?STRONG[row.sign]:tone):run;run='';};
  const finish=()=>{
    flush();
    const prefix=(out.length?'':String(row.number)).padStart(digits)+(row.flagged&&!out.length?'⚑':' ')+(out.length?' ':row.sign)+' ';
    out.push((tone?color(prefix,row.flagged?'1;38;5;226;48;5;22':tone):color(prefix,'90'))+line+(tone?color(' '.repeat(Math.max(0,room-cells)),tone):''));
    line='';cells=0;
  };
  [...row.text].forEach((char,i)=>{
    const size=cellsOf(char),mark=Boolean(row.strong&&i>=row.strong[0]&&i<row.strong[1]);
    if(cells+size>room&&cells)finish();
    if(mark!==strong){flush();strong=mark;}
    run+=char;cells+=size;
  });
  finish();
  return out;
}

function noteLines(notes,width){
  const lines=[];
  let before;
  for(const note of notes){
    const mode=/^(new file|deleted file|old|new) mode (\d+)$/.exec(note);
    if(mode?.[1]==='old'){before=mode[2];continue;}
    if(mode){
      const text=mode[1]==='new'?'File mode '+before+' → '+mode[2]:
        (mode[1]==='new file'?'New file':'Deleted file')+(mode[2]==='100644'?'':' · mode '+mode[2]);
      lines.push(...literalLines(text,width).map(line=>color(line,'33')));
    }else lines.push(...literalLines(note,width).map(line=>
      note.startsWith('+')?color(line,'32'):note.startsWith('-')?color(line,'31'):/^(rename|copy|similarity|Binary)/.test(note)?color(line,'33'):line));
  }
  return lines;
}

// Only the rows near a line of the new version, or everything if it is not there.
function near(files,{line,rows}){
  for(const file of files)for(const hunk of file.hunks){
    const at=hunk.rows.findIndex(row=>row.sign!=='-'&&row.number===line);
    if(at<0)continue;
    const from=Math.max(0,at-rows),kept=hunk.rows.slice(from,at+rows+1);
    return [{...file,hunks:[{...hunk,line:from?kept.find(row=>row.sign!=='-').number:hunk.line,rows:kept}]}];
  }
  return files;
}

function build(text,width,header,flagged,focus){
  let files=parseDiff(text),at=0;
  const out=[];
  if(focus?.rows)files=near(files,focus);
  for(const file of files){
    if(header&&file.path){
      if(out.length)out.push('');
      out.push(...literalLines('▌ '+file.path+'  +'+file.added+' −'+file.removed,width).map(line=>color(line,'1;36')));
    }
    out.push(...noteLines(file.notes,width));
    const digits=String(file.hunks.reduce((max,hunk)=>hunk.rows.reduce((n,row)=>Math.max(n,row.number||0),max),0)).length;
    for(const hunk of file.hunks){
      const [title]=literalLines('┄┄ Line '+hunk.line+(hunk.context?' · '+hunk.context:'')+' ',width);
      out.push(color(title+'┄'.repeat(Math.max(0,width-stringWidth(title))),'36'));
      emphasize(hunk.rows);
      if(flagged)for(const row of hunk.rows)row.flagged=row.sign==='+'&&flagged.has(row.text.replace(/\s+/g,' ').trim());
      // mark: false only moves there, for a block of lines.
      if(focus&&focus.mark!==false)for(const row of hunk.rows)row.flagged=row.sign==='+'&&row.number===focus.line;
      for(const row of hunk.rows){
        if(row.flagged&&focus)at=out.length;
        out.push(...(row.sign==='\\'?literalLines(row.text,width).map(line=>color(line,'90')):contentLines(row,digits,width)));
      }
    }
  }
  return {lines:out,at,added:files.reduce((n,f)=>n+f.added,0),removed:files.reduce((n,f)=>n+f.removed,0)};
}

// The dashboards repaint often, so the latest diffs stay formatted.
const cache=new Map();
// flagged: added lines to mark with ⚑, with whitespace collapsed. focus: {line, rows},
// the one added line to mark, by its number, and how many rows to keep around it. The
// result says where it is in `at`.
export function prettyDiff(text,width,{header=true,flagged,focus}={}){
  width=Math.max(1,width);
  const hit=cache.get(text);
  if(hit?.width===width&&hit.header===header&&hit.flagged===flagged&&hit.focus?.line===focus?.line&&hit.focus?.rows===focus?.rows&&hit.focus?.mark===focus?.mark)return hit.view;
  const view=build(text,width,header,flagged,focus);
  cache.delete(text);cache.set(text,{width,header,flagged,focus,view});
  if(cache.size>8)cache.delete(cache.keys().next().value);
  return view;
}
