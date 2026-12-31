import {markdown,textLines} from "./markdown.mjs";
import {statuses} from "./status-labels.mjs";

export function issueDetailLines(state,selected,width){
  const {containerDetails,errorViewer,issueDetails}=state;
  if(containerDetails)return ["Container details: "+containerDetails.agent,"",...textLines(containerDetails.text,width)];
  if(state.errorLoading)return ["Loading agent output…"];
  if(errorViewer)return [
    "Agent output for issue #"+errorViewer.issue+" ("+errorViewer.agent+"):","",
    ...markdown(errorViewer.text||"(No output was captured.)",width)
  ];
  if(!selected)return ["Select an issue to see its details."];
  if(state.detailsLoading)return ["Loading issue details…"];
  if(!issueDetails)return ["Issue details unavailable."];
  const labels=(issueDetails.labels||[]).map(label=>statuses.shown(label.name));
  return [
    ...textLines("Issue #"+selected.number+": "+issueDetails.title,width),
    ...textLines("URL: "+issueDetails.url,width),
    ...textLines("Labels: "+labels.join(", "),width),
    "","Description:",...markdown(issueDetails.body||"(empty)",width)
  ];
}
