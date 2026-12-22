import {sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');

export async function appConfig(){
  const config=JSON.parse(await readFile(resolve(root,'github-app/config.json'),'utf8'));
  return {...config,issuer:process.env.PR_APP_ID||config.issuer,
    keyPath:resolve(root,process.env.PR_APP_KEY_PATH||config.keyPath)};
}

async function appInstallation(repo,{slug,issuer,keyPath},request){
  if(!/^[\w.-]+\/[\w.-]+$/.test(repo))throw Error('Invalid GitHub repository.');
  if(!issuer)throw Error('Set PR_APP_ID to the '+slug+' App ID or Client ID.');
  const now=Math.floor(Date.now()/1000);
  const data=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iat:now-60,exp:now+540,iss:String(issuer)});
  const jwt=data+'.'+sign('RSA-SHA256',Buffer.from(data),await readFile(keyPath)).toString('base64url');
  async function api(path,token,body){
    const response=await request('https://api.github.com'+path,{
      method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',
        'Content-Type':'application/json','User-Agent':'issue-dispatcher'},
      body:body&&JSON.stringify(body)
    });
    if(!response.ok){
      const error=await response.json().catch(()=>({}));
      throw Error(slug+' '+path+' ('+response.status+') '+[error.message,...(Array.isArray(error.errors)?error.errors.map(e=>e.message):[])].filter(Boolean).join(' '));
    }
    return response.json();
  }
  const info=await api('/repos/'+repo+'/installation',jwt);
  if(info.app_slug!==slug)throw Error('Expected '+slug+' but GitHub returned '+info.app_slug+'. Check the app registration.');
  if(info.suspended_at)throw Error(slug+' installation '+info.id+' is suspended.');
  return {info,api,jwt,slug};
}

export async function installation(repo,config,request=fetch){
  const {info,api,jwt,slug}=await appInstallation(repo,config,request);
  if(info.permissions?.pull_requests!=='write')
    throw Error(slug+' installation '+info.id+' on '+repo+' needs Pull requests read and write access. Current grant: '+(info.permissions?.pull_requests||'none')+'.');
  const auth=await api('/app/installations/'+info.id+'/access_tokens',jwt,{
    repositories:[repo.split('/')[1]],permissions:{pull_requests:'write'}
  });
  if(!auth.token||auth.permissions?.pull_requests!=='write')throw Error('Missing GitHub App review permission.');
  return {
    login:slug+'[bot]',
    // Comments only: the owner approves and merges every PR.
    post:(number,commit_id,event,body)=>{
      if(event!=='COMMENT')throw Error('The App posts advisory comments only. The owner approves and merges.');
      return api('/repos/'+repo+'/pulls/'+number+'/reviews',auth.token,{commit_id,event,body});
    }
  };
}

// Agents only read: code, issues and PRs of one repository. The host makes
// every write (push, PR, labels, comments) after its checks. The App never
// gets the Workflows permission, and never approves or merges.
export const scopes={
  agent:{contents:'read',issues:'read',pull_requests:'read'},
  host:{contents:'write',issues:'write',pull_requests:'write'}
};
const permissionNames={contents:'Contents',issues:'Issues',pull_requests:'Pull requests'};
const grants=(granted,wanted)=>granted==='write'||granted===wanted;

// Short-lived installation token for one repository with exactly the given
// permissions. There is deliberately no fallback to the user's GitHub login.
export async function appToken(repo,config,permissions=scopes.agent,request=fetch){
  const {info,api,jwt,slug}=await appInstallation(repo,config,request);
  const missing=Object.entries(permissions).filter(([key,level])=>!grants(info.permissions?.[key],level));
  if(missing.length)throw Error(slug+' needs '+missing.map(([key,level])=>permissionNames[key]+' '+(level==='write'?'read and write':'read')).join(', ')+' access on '+repo+'.');
  const auth=await api('/app/installations/'+info.id+'/access_tokens',jwt,{repositories:[repo.split('/')[1]],permissions});
  if(!auth.token||Object.entries(permissions).some(([key,level])=>auth.permissions?.[key]!==level)||
     (auth.repositories&&auth.repositories.map(r=>r.full_name).join()!==repo))throw Error('GitHub returned a token with unexpected scope.');
  return {token:auth.token,expires:auth.expires_at,login:slug+'[bot]'};
}

// Read-only token for an agent session.
export const agentToken=async repo=>appToken(repo,await appConfig(),scopes.agent);

// Keeps GH_TOKEN in this process set to a host token, so every gh and git
// write here and in child launchers acts as the App. Tokens last an hour and
// are renewed every 30 minutes. If the App is unavailable, GH_TOKEN keeps the
// user's own credential and onStatus reports why.
export async function useAppForWrites(repo,{onStatus=()=>{},mint=async()=>appToken(repo,await appConfig(),scopes.host)}={}){
  const renew=async()=>{
    try{
      const access=await mint();
      process.env.GH_TOKEN=access.token;delete process.env.GITHUB_TOKEN;
      onStatus({login:access.login,expires:access.expires});
    }catch(error){onStatus({error:String(error.message).replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,300)});}
  };
  await renew();
  const timer=setInterval(renew,30*60*1000);timer.unref?.();
  return ()=>clearInterval(timer);
}
