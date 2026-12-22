import {chromium} from 'playwright-core';
import {createServer} from 'node:net';
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true});
const page=await browser.newPage({serviceWorkers:'block'});
const origin=process.env.APP_ORIGIN;
await page.context().route('**/*',route=>{
  const url=new URL(route.request().url());
  return url.origin===origin?route.continue():route.abort();
});
const logs=[];
function log(value){logs.push(String(value).slice(0,2000));if(logs.length>100)logs.shift();}
page.on('console',m=>log(m.type()+' '+m.text()));
page.on('pageerror',e=>log(e.message));
page.on('requestfailed',r=>log('Request failed '+r.url()));
async function action([cmd,a,b]){
  if(cmd==='open')await page.goto(origin,{waitUntil:'domcontentloaded'});
  else if(cmd==='reload')await page.reload({waitUntil:'domcontentloaded'});
  else if(cmd==='click')await page.locator(a).click({timeout:5000});
  else if(cmd==='point')await page.mouse.click(Number(a),Number(b));
  else if(cmd==='key')await page.keyboard.press(a);
  else if(cmd==='text')return {text:(await page.locator('body').innerText()).slice(0,20000)};
  else if(cmd==='logs')return {logs};
  else if(cmd==='screenshot')return {image:(await page.screenshot()).toString('base64')};
  else if(cmd==='webgl')return {webgl2:await page.evaluate(()=>!!document.createElement('canvas').getContext('webgl2'))};
  else throw Error('Unknown browser action');
  return {url:page.url()};
}
createServer(s=>{let data='';s.on('data',async chunk=>{data+=chunk;if(data.includes('\n')){
  try{s.end(JSON.stringify(await action(JSON.parse(data))));}catch(e){s.end(JSON.stringify({error:e.message}));}
}});}).listen('/tmp/browser.sock');
