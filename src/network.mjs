// Prints the other addresses that agents may reach, for agent-runtime.sh. They come only
// from the personal settings of this computer, never from a repository.
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {adapters} from './agent-adapters.mjs';
import {personal,requireSettings} from './settings.mjs';

// The fixed ones are already in the proxy, and Squid warns about a repeated name.
const FIXED=[...adapters.values()].flatMap(({network})=>Object.values(network).flat());
export const extraDomains=(own=personal)=>own.network.allow.filter(name=>!FIXED.includes(name));
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){requireSettings();process.stdout.write(extraDomains().join(' '));}
