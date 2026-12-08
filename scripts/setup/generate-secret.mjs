import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const directory = resolve('private');
await mkdir(directory, { recursive: true, mode: 0o700 });
await writeFile(resolve(directory, 'secret.txt'), randomBytes(32).toString('base64url') + '\n', {
  mode: 0o600,
  flag: 'wx'
});
console.log('Material criptográfico gravado em private/secret.txt.');
