import {compact,duration,name,stamp,unit} from '../format.js';
import {html} from '../html.js';
import {kindOf} from '../usage.js';

export function TokenCells({tokens,complete=true}){
  const values=tokens?[
    compact(tokens.input+tokens.cacheWrite),
    compact(tokens.cacheRead),
    (complete?'':'≥')+compact(tokens.output)
  ]:['?','?','?'];
  return values.map((value,i)=>html`<td key=${i} class=${tokens?'n':'n soft'}>${value}</td>`);
}

function Row({run,usage,withTask,used}){
  return html`<tr>
    <td class="date">${stamp(run.started)}</td>
    ${withTask&&html`<td class="w">${usage.label(run.task)}</td>`}
    <td>${kindOf(run).text}${run.on==='pr'&&!withTask&&' on PR #'+run.number}${!run.ok&&' · failed'}</td>
    <td class="models">
      ${name(run.agent)}${run.level&&' '+run.level}
      <div class="soft small">${run.models.join(', ')}</div>
    </td>
    <td class="n">${duration(run.ended-run.started)}</td>
    <${TokenCells} tokens=${run.tokens} complete=${run.complete} />
    <td class="n">${used===undefined?'?':unit(used,usage.windowOf(run.agent)?.window)}</td>
  </tr>`;
}

// hour: the use of each run in one hour, instead of in its window.
export function RunTable({usage,list,withTask,hour}){
  if(!list.length)return html`<p class="soft">No run.</p>`;
  const usedBy=run=>hour?hour.runs.get(run.id):run.used[usage.windowOf(run.agent)?.window];
  return html`<table>
    <thead><tr>
      <th>Started</th>
      ${withTask&&html`<th>For</th>`}
      <th>Work</th>
      <th>Agent and model</th>
      <th class="n">Time</th>
      <th class="n">New</th>
      <th class="n">Cached</th>
      <th class="n">Written</th>
      <th class="n">${hour?'Used in this hour (est.)':'Window used (est.)'}</th>
    </tr></thead>
    <tbody>
      ${[...list].sort((a,b)=>b.started-a.started).map(run=>html`<${Row}
        key=${run.id}
        run=${run}
        usage=${usage}
        withTask=${withTask}
        used=${usedBy(run)}
      />`)}
    </tbody>
  </table>`;
}
