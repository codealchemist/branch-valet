import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stdin, stdout } from 'node:process';

const folder = process.argv[2];
if (!folder) {
  console.error('Usage: npm start -- <project-folder>');
  process.exit(2);
}
if (!stdin.isTTY || !stdout.isTTY) {
  console.error('Interactive terminal required.');
  process.exit(2);
}

const options = [
  { label: 'Issues', key: 'i', script: 'dispatcher.mjs' },
  { label: 'Pull requests', key: 'p', script: 'pr-dispatcher.mjs' },
  { label: 'Todo to issues', key: 't', script: 'todo-dispatcher.mjs' },
];
let selected = 0;
function draw() {
  const width = Math.max(42, Math.min(stdout.columns || 80, 72));
  const art = readFileSync(new URL('../assets/branch-valete.txt', import.meta.url), 'utf8').trimEnd();
  const lines = ['\x1b[2J\x1b[H', '\x1b[36m' + art + '\x1b[0m', '', 'Choose a workspace'];
  options.forEach((option, i) => {
    const row = `  ${option.key.toUpperCase()}  ${option.label}`.padEnd(width - 2);
    lines.push(i === selected ? `\x1b[30;43m${row}\x1b[0m` : row);
  });
  lines.push('', '↑/↓ or j/k move   Enter or → select   i/p/t choose   q quit');
  stdout.write(lines.join('\n'));
}
function launch() {
  stdin.setRawMode(false);
  stdin.pause();
  stdin.off('data', onKey);
  stdout.write('\x1b[2J\x1b[H');
  const child = spawn(process.execPath, [new URL(`./${options[selected].script}`, import.meta.url).pathname, folder, ...process.argv.slice(3)], { stdio: 'inherit' });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', (code, signal) => { process.exitCode = signal ? 1 : (code ?? 1); });
}
function onKey(key) {
  if (key === '\u0003' || key === 'q') { stdout.write('\x1b[2J\x1b[H'); stdin.setRawMode(false); process.exit(0); }
  if (key === '\u001b[A' || key === 'k') selected = (selected + options.length - 1) % options.length;
  else if (key === '\u001b[B' || key === 'j') selected = (selected + 1) % options.length;
  else if (options.some(option => option.key === key)) selected = options.findIndex(option => option.key === key);
  else if (key === '\r' || key === '\u001b[C') return launch();
  else return;
  draw();
}
stdin.setRawMode(true);
stdin.setEncoding('utf8');
stdin.on('data', onKey);
draw();
