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

export async function installation(repo,{slug,issuer,keyPath},request=fetch){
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
  if(info.permissions?.pull_requests!=='write')
    throw Error(slug+' installation '+info.id+' on '+repo+' needs Pull requests read and write access. Current grant: '+(info.permissions?.pull_requests||'none')+'.');
  const auth=await api('/app/installations/'+info.id+'/access_tokens',jwt,{
    repositories:[repo.split('/')[1]],permissions:{pull_requests:'write'}
  });
  if(!auth.token||auth.permissions?.pull_requests!=='write')throw Error('Missing GitHub App review permission.');
  return {
    login:slug+'[bot]',
    post:(number,commit_id,event,body)=>api('/repos/'+repo+'/pulls/'+number+'/reviews',auth.token,{commit_id,event,body})
  };
}
