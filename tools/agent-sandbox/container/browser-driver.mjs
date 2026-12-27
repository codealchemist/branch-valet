import {chromium} from 'playwright-core';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
// The PNG decoder that Playwright uses itself.
const {PNG}=createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
// There is no GPU here. Chromium renders WebGL in software and is dropping the
// automatic fallback to it, so ask for it by name.
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true,args:['--enable-unsafe-swiftshader']});
const page=await browser.newPage({serviceWorkers:'block'});
// A 3D page draws one or two frames per second, and a click waits for frames.
const PATIENCE=60000;
page.setDefaultTimeout(PATIENCE);
const origin=process.env.APP_ORIGIN;
await page.context().route('**/*',route=>{
  const url=new URL(route.request().url());
  return url.origin===origin?route.continue():route.abort();
});
const logs=[];
function log(value){logs.push(String(value).slice(0,2000));if(logs.length>100)logs.shift();}
page.on('console',m=>log(m.type()+' '+m.text()));
page.on('pageerror',e=>log(e.message));
page.on('crash',()=>log('Page crashed. Use open to start it again.'));
page.on('requestfailed',r=>log('Request failed '+r.url()));
// Runs JavaScript in the page, for example a debug helper that sets a game up.
async function evaluate(code){
  let timer;
  const late=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('The script did not finish in 120 seconds')),120000);});
  try{
    const value=await Promise.race([page.evaluate(code),late]);
    return value===undefined?null:JSON.stringify(value).slice(0,20000);
  }finally{clearTimeout(timer);}
}
// One capture for the owner, as raw RGB. The host writes the image file, so it never
// opens one from here. Restore goes back to the size that the agent was using.
const touch=(await page.context().newCDPSession(page));
const setTouch=on=>touch.send('Emulation.setTouchEmulationEnabled',{enabled:on,maxTouchPoints:on?5:1});
let before;
async function frame(width,height,touches){
  if(!page.url().startsWith(origin))throw Error('Open the app first');
  before??=page.viewportSize();
  await setTouch(touches);
  await page.setViewportSize({width,height});
  // Time for transitions, then for a frame in the new size.
  await page.waitForTimeout(500);
  await evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())))');
  const {data}=PNG.sync.read(await page.screenshot({timeout:PATIENCE*2}));
  const rgb=Buffer.alloc(data.length/4*3);
  for(let from=0,to=0;from<data.length;from+=4){rgb[to++]=data[from];rgb[to++]=data[from+1];rgb[to++]=data[from+2];}
  return {frame:rgb.toString('base64')};
}
async function restore(){
  if(!before)return;
  await setTouch(false);await page.setViewportSize(before);before=undefined;
}
async function action([cmd,a,b,c]){
  if(cmd==='open')await page.goto(origin,{waitUntil:'domcontentloaded'});
  else if(cmd==='reload')await page.reload({waitUntil:'domcontentloaded'});
  else if(cmd==='click')await page.locator(a).click();
  else if(cmd==='point')await page.mouse.click(Number(a),Number(b));
  else if(cmd==='key')await page.keyboard.press(a);
  else if(cmd==='fill')await page.locator(a).fill(b??'');
  else if(cmd==='wait')await (/^\d+$/.test(a)?page.waitForTimeout(Math.min(Number(a),PATIENCE)):page.locator(a).first().waitFor());
  else if(cmd==='size')await page.setViewportSize({width:Number(a),height:Number(b)});
  else if(cmd==='eval')return {value:await evaluate(a)};
  else if(cmd==='text')return {text:(await page.locator('body').innerText()).slice(0,20000)};
  else if(cmd==='logs')return {logs};
  else if(cmd==='screenshot')return {image:(await page.screenshot()).toString('base64')};
  // Only the host sends these two, for browser-tool capture.
  else if(cmd==='frame')return frame(Number(a),Number(b),c===true);
  else if(cmd==='restore')await restore();
  else if(cmd==='webgl')return {webgl2:await page.evaluate(()=>!!document.createElement('canvas').getContext('webgl2'))};
  else throw Error('Unknown browser action');
  return {url:page.url()};
}
createServer(s=>{let data='';s.on('data',async chunk=>{data+=chunk;if(data.includes('\n')){
  try{s.end(JSON.stringify(await action(JSON.parse(data))));}catch(e){s.end(JSON.stringify({error:e.message}));}
}});}).listen('/tmp/browser.sock');
