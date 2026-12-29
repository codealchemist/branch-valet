// Loaded before each test file, see docs/development.md. An empty home folder keeps the
// personal settings and data of whoever runs the tests out of them.
import {mkdtempSync,rmSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';

// npm keeps its downloads, so the package test does not fetch them again.
process.env.npm_config_cache||=join(homedir(),'.npm');
const home=mkdtempSync(join(tmpdir(),'branch-valet-home-'));
process.env.HOME=home;
for(const name of ['DISPATCH_STATE_DIR','DISPATCH_OSV_DIR','DISPATCH_CAPTURES_DIR','BRANCH_VALET_SHARED','BRANCH_VALET_BMAD','BRANCH_VALET_REPO','GIT_AUTHOR_NAME','GIT_AUTHOR_EMAIL'])delete process.env[name];
process.on('exit',()=>rmSync(home,{recursive:true,force:true}));
