// What a story of BMAD 7 still needs from a person. It has to be settled before the story has
// an issue, because after that an agent builds it. It only works with text. See docs/bmad.md.
const oneLine=text=>text.replace(/\s+/g,' ').trim();
import {stripHtmlComments} from './html-text.mjs';
const STEP=/^([ \t]*)(?:[-*][ \t]+)?\**Person['’]s step(?:[ \t]*\((before|after)(?: the build)?\))?:?\**:?[ \t]+(.+)$/i;
const PLANNED=/^[ \t]*(?:[-*][ \t]+)?\**Decision\b.*\bplan[ -]checkpoint\b/im;
// Sentences that ask for an approval first, without saying so in a line of their own.
const ASKS=/\b(?:approv\w+|sign(?:s|ed)?[ -]off|confirms?)\b[^.]*\b(?:before|until|first)\b|\b(?:before|until)\b[^.]*\b(?:approv\w+|sign(?:s|ed)?[ -]off|confirms?)\b/i;

// It only reads marks and flags: no agent takes part, so the answer is always the same.
// {before, after, unsaid, asks}: lists of texts. unsaid are steps that do not say when. The
// lines below a step that are further in belong to it, such as the list of what to approve.
export function personSteps({body,planCheck,doneCheck,question}){
  const out={before:[],after:[],unsaid:[],asks:[]},lines=stripHtmlComments(body).split('\n');
  let code=false;
  for(let i=0;i<lines.length;i++){
    if(/^[ \t]*(?:```|~~~)/.test(lines[i]))code=!code;
    if(code)continue;
    const found=STEP.exec(lines[i]);
    if(found){
      const more=[],indent=/^[ \t]*/.exec(found[1])[0].length;
      while(i+1<lines.length&&lines[i+1].trim()&&/^[ \t]*/.exec(lines[i+1])[0].length>indent)more.push(oneLine(lines[++i]));
      out[found[2]?.toLowerCase()||'unsaid'].push([oneLine(found[3]),...more].join('\n'));
    }else if(!/^[ \t]*(?:[-*][ \t]+)?\**(?:Decision|Build|Unknown)\b/i.test(lines[i])&&!/^[ \t]*[#|]/.test(lines[i])&&ASKS.test(lines[i]))out.asks.push(oneLine(lines[i].replace(/^[ \t]*[-*][ \t]+/,'').replaceAll('**','')));
  }
  // The checkpoints of BMAD's list of stories. The answer of the first one is a line too.
  if(planCheck&&!PLANNED.test(body))out.before.push('approve its plan (plan_checkpoint in tickets.toml). The answer is a line "Decision: <date>, plan checkpoint approved"');
  if(question)out.before.unshift('answer this question: '+question);
  if(doneCheck)out.after.push('approve the result (done_checkpoint in tickets.toml)');
  return out;
}

// What the owner still has to settle before the issue: one text for each point. Everything at
// once, so that one round of answers is enough. steps is what personSteps() gives.
export function openPoints({before,after,unsaid},hitl){
  const open=[...before,...unsaid.map(text=>text+' (the story does not say whether this comes before or after the build)')];
  return open.length||!hitl||after.length?open:['say what a person does in this story. BMAD marked it for one, but the story does not say for what. Write that step in the story, or set hitl: false when everything is decided'];
}
// The same as one text, or "".
export function personOpen(steps,hitl){
  const open=openPoints(steps,hitl);
  if(open.length)return 'It still needs you before an agent builds it: '+(open.length===1?open[0]:open.map((text,i)=>'\n'+(i+1)+'. '+text).join(''));
  return '';
}
