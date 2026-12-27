import {clock,midnight,name,stamp,timer} from '../format.js';
import {html} from '../html.js';
import {useNow} from '../live.js';

const MOST=3;

function Job({job,now}){
  const {agent,on,number,step,started,inLine,title}=job;
  const parts=[
    [agent&&name(agent),number&&(on==='pr'?'PR ':'')+'#'+number].filter(Boolean).join(' '),
    step,
    inLine?'in line':started&&timer(now-started)
  ];
  return html`<div class="job" title=${title}>${parts.filter(Boolean).join(' · ')}</div>`;
}

export function Running({usage,work,stopped}){
  const tick=useNow(1000),now=stopped||tick,jobs=work?.running||[],shown=jobs.length>MOST?MOST-1:MOST;
  let last=0;
  for(const run of usage.runs.values())last=Math.max(last,run.ended);
  return html`<div>
    <strong>${stopped?'Running then':'Running now'}</strong><span class="soft"> ${jobs.length||''}</span>
    ${jobs.slice(0,shown).map(job=>html`<${Job} key=${[job.repo,job.on,job.number,job.started].join()} job=${job} now=${now} />`)}
    ${jobs.length>shown&&html`<div class="job soft" title=${jobs.slice(shown).map(job=>'#'+job.number+' '+job.step).join(', ')}>and ${jobs.length-shown} more</div>`}
    ${!jobs.length&&html`<div class="job soft">${work?'Nothing':'Reading…'}</div>`}
    ${last>0&&jobs.length<MOST&&html`<div class="job soft more">Last finished ${(last>=midnight(now)?clock:stamp)(last)}</div>`}
  </div>`;
}
