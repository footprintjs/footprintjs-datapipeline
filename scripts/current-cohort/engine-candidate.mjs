import { fileURLToPath } from 'node:url';
import { runEngineCandidate } from './run.mjs';

await runEngineCandidate(fileURLToPath(new URL('../../', import.meta.url)), process.argv[2]);
