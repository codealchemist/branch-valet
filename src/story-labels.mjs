// The labels that the issue of a story gets.
import {typeLabel} from './change-types.mjs';
import {statuses} from './status-labels.mjs';

// type is the one that you chose, for a story that does not say it. With BMAD 7 the issue has
// the labels that Sofia (bmad-agent-po) gives it. There an agent may start on it once the
// issues that block it are closed, so a story that waits gets status:ready too. One for a
// person never does by itself.
export function storyLabels(row,type,names=statuses.names){
  const rest=[...(row.type||type?[typeLabel(row.type||type)]:[]),...(row.release?['release:'+row.release]:[])];
  if(!names)return [...(row.state==='ready'?['status:ready']:[]),...rest];
  const kind=names.types[row.kind||'story'];
  return [...(['ready','waiting'].includes(row.state)&&!row.hitl?['status:ready']:[]),...(kind?[kind]:[]),names.status.backlog,...(row.hitl?['hitl']:[]),...(row.risk?['risk:'+row.risk]:[]),...rest];
}
