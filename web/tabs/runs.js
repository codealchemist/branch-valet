import {addDays,clock,date,HOUR} from '../format.js';
import {html} from '../html.js';
import {RunTable} from '../parts/run-table.js';

export function Runs({usage,chosen,set}){
  const {agent,day,hour}=chosen,end=addDays(day,1),cell=hour!==null&&usage.hoursOf(agent).get(hour);
  const [from,to]=hour===null?[day,end]:[hour,hour+HOUR];
  const list=[...usage.runs.values()].filter(run=>run.agent===agent&&run.ended>from&&run.started<to||cell&&cell.runs.has(run.id));
  return html`<section class="card">
    <div class="head">
      <h2>${hour===null?'Runs of '+date(day):'Runs of '+date(day)+' from '+clock(from)+' to '+clock(to)}</h2>
      ${hour!==null&&html`<button type="button" onClick=${()=>set({hour:null})}>Show the whole day</button>`}
    </div>
    <div class="panel" key=${[agent,day,hour].join()}>
      <${RunTable} usage=${usage} list=${list} withTask=${true} hour=${cell} />
    </div>
  </section>`;
}
