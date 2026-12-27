// Standard labels, shared by issue work, new issues and tests of pull requests.
export const labelDefinitions=[
  {name:'agent:claude',color:'6F42C1',description:'Route work to the local Claude agent.',manual:true},
  {name:'agent:codex',color:'1F6FEB',description:'Route work to the local Codex agent.',manual:true},
  {name:'agent:copilot',color:'8250DF',description:'Route work to GitHub Copilot Coding Agent.',manual:true},
  {name:'status:ready',color:'2DA44E',description:'Ready for an agent to start work.',manual:true},
  {name:'status:in-progress',color:'D29922',description:'An agent has started work.'},
  {name:'status:in-review',color:'1F6FEB',description:'An agent has opened or updated a pull request for review.'},
  {name:'status:done',color:'6E7781',description:'Work is complete and accepted.'},
  {name:'review:pending',color:'FBCA04',description:'A second agent is reviewing the pull request.'},
  {name:'review:complete',color:'0E8A16',description:'The second-agent code review is complete.'},
  {name:'review:changes-requested',color:'D93F0B',description:'On a pull request: a review asks for changes. Its agent makes them.'},
  {name:'test:changes-needed',color:'D93F0B',description:'Tested by a person. It needs the fixes in the comments.'},
  {name:'test:passed',color:'0E8A16',description:'Tested by a person. This version works.'},
  {name:'model:light',color:'BFD4F2',description:'Small or mechanical work. Agents use their lighter model.',manual:true},
  {name:'model:standard',color:'5B8DEF',description:'Normal work. Agents use their usual model.',manual:true},
  {name:'model:deep',color:'1D3F91',description:'Hard or risky work. Agents use their strongest settings.',manual:true},
  {name:'priority:critical',color:'B60205',description:'Highest priority issue.',manual:true},
  {name:'priority:high',color:'D93F0B',description:'High priority issue.',manual:true},
  {name:'priority:medium',color:'FBCA04',description:'Normal priority issue.',manual:true},
  {name:'priority:low',color:'0E8A16',description:'Low priority issue.',manual:true}
];
