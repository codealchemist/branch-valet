// What is left of each account, what runs now and what the use was for, always on top.
import {clock,date,name,short} from '../format.js';
import {html} from '../html.js';
import {MiniRing} from './mini-ring.js';
import {Running} from './running.js';

const windowText=item=>item.period||(item.minutes===10080?'week':item.minutes===300?'5 h':short(item.minutes)+' window');

function Left({item,now}){
  const reset=Date.parse(item.resetsAt),near=Math.abs(reset-now)<20*3600000,when=(near?clock:date)(reset);
  // After a reset the last reading says nothing about the new window.
  if(reset<=now)return html`<div>
    <b>?</b><span class="soft"> ${windowText(item)}</span>
    <div class="soft more">Was reset ${when}, not read since</div>
  </div>`;
  return html`<div>
    <b>${item.availablePercent}%</b><span class="soft"> left, ${windowText(item)}</span>
    <div class="meter"><i style=${{width:item.availablePercent+'%'}}></i></div>
    <div class="soft more">
      Resets ${when}${item.credits&&' · '+item.credits.used.toLocaleString('en-US')+' of '+item.credits.included.toLocaleString('en-US')+' credits used'}
    </div>
  </div>`;
}

function Account({account,now}){
  const {agent,plan,readAt,windows}=account,read=Date.parse(readAt),old=now-read>20*3600000;
  return html`<div class=${windows.length>1?'wide':''}>
    <strong>${name(agent)}</strong>
    <span class="soft"> ${plan?name(plan)+' · ':''}read ${(old?date:clock)(read)}</span>
    <div class=${windows.length>1?'two':''}>
      ${windows.map(item=>html`<${Left} key=${item.period||item.minutes} item=${item} now=${now} />`)}
    </div>
  </div>`;
}

export function Strip({usage,work,now,stopped,days,open,shown}){
  return html`<section class="strip" aria-label="What is left, what runs and where it went">
    ${usage.accounts.map(account=>html`<${Account} key=${account.agent} account=${account} now=${now} />`)}
    <${Running} usage=${usage} work=${work} stopped=${stopped} />
    ${usage.agents.length>0&&html`<${MiniRing} usage=${usage} days=${days} now=${now} open=${open} shown=${shown} />`}
  </section>`;
}
