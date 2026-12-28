// Where BranchValet keeps its data on this computer. DISPATCH_STATE_DIR names another folder
// for all of it. Read on each call, so that a test can change it.
import {homedir} from 'node:os';
import {join} from 'node:path';

export const stateRoot=()=>process.env.DISPATCH_STATE_DIR||join(homedir(),'.branch-valet');
// The records of issues and pull requests, one folder per repository. In the default folder
// they have one of their own. In a chosen folder they are directly inside, as always.
export const recordsRoot=()=>process.env.DISPATCH_STATE_DIR||join(stateRoot(),'verification');
