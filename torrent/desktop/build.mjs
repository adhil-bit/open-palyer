// Copies the shared download screen (../web) into www/.
import { cpSync, rmSync } from 'node:fs';
rmSync('www', { recursive: true, force: true });
cpSync('../web', 'www', { recursive: true });
console.log('www/ ready');
