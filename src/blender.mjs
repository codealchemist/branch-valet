import {providers} from './agent-adapters.mjs';
import {resources} from './resource-scheduler.mjs';
import {execFile, spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const worker = readFileSync(new URL('./blender-worker.py', import.meta.url), 'utf8');
const failure = report => JSON.stringify({ok: false, report, files: {}}) + '\n';

const image = 'blender-mcp-sandbox:5.3.1-lab1.0.3';
const workerName = 'branch-valet-blender';
export const workerArgs = [
  'run', '--rm', '-i', '--pull=never', '--name', workerName,
  '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--memory', '3g', '--memory-swap', '3g', '--cpus', '3', '--pids-limit', '256',
  '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m',
  '--tmpfs', '/home/blender/work/export:rw,nosuid,nodev,noexec,size=64m,uid=1000,gid=1000',
  '--log-driver', 'none', '--entrypoint', '/usr/bin/timeout',
  image, '-k', '5', '240', '/usr/bin/python3', '-I', '-c', worker
];

async function run(request) {
  // Treat both ends as untrusted. No agent data in Docker options, paths or shell commands.
  const task = exec('docker', workerArgs, {timeout: 260000, maxBuffer: 47 << 20});
  task.child.stdin.on('error', () => {});
  task.child.stdin.end(request);
  try {
    const {stdout} = await task;
    if (!stdout.endsWith('\n') || stdout.indexOf('\n') !== stdout.length - 1)
      return failure('Malformed worker response');
    return stdout;
  } catch (err) {
    return failure(err.code === 124 || err.killed ? 'Blender timed out or exceeded output limit' :
      'Blender worker failed: ' + (err.stderr || String(err.code)).slice(-1500));
  }
}

export function createQueue(execute = run) {
  let tail = Promise.resolve();
  return request => {
    const result = tail.then(() => execute(request));
    tail = result.then(() => {}, () => {});
    return result;
  };
}

let jobs = 0, running = false, lastStatus = 'CHECKING';
export function blenderStatus() {
  if (!jobs) return lastStatus;
  const waiting = jobs - Number(running);
  return (running ? 'BUSY' : 'QUEUED') + (waiting ? ' +' + waiting : '');
}

export async function refreshBlender() {
  try {
    const {stdout} = await exec('docker', ['ps','-a','--filter','name=^/'+workerName+'$','--format','{{.State}}'], {timeout:5000});
    if (stdout.trim()) lastStatus = stdout.trim().toUpperCase();
    else {
      const images = await exec('docker',['image','ls','-q',image],{timeout:5000});
      lastStatus = images.stdout.trim() ? 'IDLE' : 'NO IMAGE';
    }
  } catch { lastStatus = 'UNKNOWN'; }
}

const schedule = createQueue();
async function enqueue(request,provider) {
  jobs++;
  try{
    return await resources.run('blender',{label:provider+' render',container:workerName,timeoutMs:360000},async()=>{
      running=true;
      try{return await schedule(request);}
      finally{running=false;}
    });
  }catch(e){return failure(e.message);}
  finally { if (--jobs === 0) void refreshBlender(); }
}
const connections = new Map();

// Called by the existing container status poll. Reconnect after agent restarts.
export function connectBlender(provider) {
  if (!providers.includes(provider) || connections.has(provider)) return;
  const relay = spawn('docker', ['exec', '-i', 'branch-valet-agent-' + provider,
    '/usr/bin/python3', '-I', '/opt/dispatcher/blender-relay.py'], {stdio: ['pipe','pipe','ignore']});
  connections.set(provider, relay);
  relay.once('close', () => connections.delete(provider));
  relay.on('error', () => relay.kill());
  relay.stdin.on('error', () => relay.kill());
  let pending = '', busy = false;
  relay.stdout.setEncoding('utf8');
  relay.stdout.on('data', async chunk => {
    pending += chunk;
    if (busy || pending.length > (1 << 20) + 1) return relay.kill();
    if (!pending.includes('\n')) return;
    if (pending.indexOf('\n') !== pending.length - 1) return relay.kill();
    busy = true;
    const request = pending;
    pending = '';
    try {
      const response = await enqueue(request,provider);
      if (relay.stdin.writable) relay.stdin.write(response);
    } catch {
      relay.kill();
    } finally {
      busy = false;
    }
  });
}
