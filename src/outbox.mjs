// Text the host posts on GitHub for an agent, such as a review. It is checked
// for private data first. With findings it waits here for your decision, in
// memory only, because it still holds the values.
import {randomUUID} from 'node:crypto';
import {textPrivacy} from './git-transport.mjs';
import {privacyView} from './privacy-view.mjs';

// The store that the decision screen expects, for a request that is not saved.
export function pendingDecision(items,provider){
  let state={held:true,provider,pending:{kind:'privacy',id:randomUUID(),items}};
  return {read:()=>structuredClone(state),save:next=>{state=structuredClone(next);}};
}
export function decided(store){
  const {pending,decision}=store.read(),accepted=new Set(decision.allowed.map(item=>item.key));
  return {accepted:[...accepted],rejected:pending.items.map(item=>item.key).filter(key=>!accepted.has(key))};
}

export function outbox({repo,check=textPrivacy({repo})}){
  const waiting=new Map();
  // message: {text, place, scope, branch, pull, provider, target, post(text)}.
  // Returns {result} once posted, or {held: [findings]}.
  async function send(id,message){
    waiting.delete(id);
    const {text,place,scope,branch,pull,cleared}=message;
    const found=await check({texts:[{place,scope,text}],branch,pull,cleared});
    if(!found.items.length)return {result:await message.post(text)};
    waiting.set(id,{message,found,store:pendingDecision(found.items,message.provider)});
    return {held:found.items};
  }
  return {send,has:id=>waiting.has(id),ids:()=>[...waiting.keys()],
    store:id=>waiting.get(id)?.store,
    view(id){
      const {message,found,store}=waiting.get(id);
      return privacyView(store,{target:message.target,problems:found.problems,outcome:{
        accept:'Accepting publishes this on GitHub.',
        rejected:'Each rejected value is replaced with [removed]. The rest is checked again and posted.',
        accepted:'The text is posted as it is, with the accepted values.',
        submit:rejected=>rejected?'Remove '+rejected+' and post':'Post on GitHub'
      }});
    },
    // Applies the saved decision and sends the text again. The result is checked
    // like the first one, so only accepted values can go out.
    async resume(id){
      const {message,found,store}=waiting.get(id),{accepted,rejected}=decided(store);
      try{return await send(id,{...message,text:found.remove(message.text,rejected),cleared:[...(message.cleared||[]),...accepted]});}
      catch(error){
        // Nothing was posted, so the text stays here and can be decided again.
        waiting.set(id,{message,found,store:pendingDecision(found.items,message.provider)});
        throw error;
      }
    }};
}
