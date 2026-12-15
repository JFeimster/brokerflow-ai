import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

// One external, per-user Sandbox environment file for both local commands.
const localAppData = process.env.LOCALAPPDATA || join(homedir(), '.local', 'share');
const envPath = join(localAppData, 'DistilledConnect', 'sandbox.env');
if (process.env.OneDrive && resolve(envPath).toLowerCase().startsWith(resolve(process.env.OneDrive).toLowerCase() + '\\')) throw new Error('Sandbox credentials must be outside OneDrive');
process.loadEnvFile(envPath);
const command = process.argv[2];
if (command === 'preview') await import('./distilled-connect-local.js');
else if (command === 'test') await import('./distilled-connect-sandbox.js');
else throw new Error('Expected preview or test');
