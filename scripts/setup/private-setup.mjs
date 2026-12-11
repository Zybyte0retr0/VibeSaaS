import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

const checkout = resolve('.');
const configDir = process.argv[2] ? resolve(process.argv[2]) : resolve('private');
const dataDir = resolve(configDir, 'postgres');
const insideCheckout = relative(checkout, configDir);
const isOutside = insideCheckout === '..' || insideCheckout.startsWith('..' + sep) || isAbsolute(insideCheckout);
const isIgnored = insideCheckout === 'private' || insideCheckout.startsWith('private' + sep);

if (!isOutside && !isIgnored) {
  throw new Error('Use private/ ou um diretório fora da raiz do projeto.');
}

await mkdir(configDir, { recursive: true, mode: 0o700 });
const defaults = [
  'HOST=127.0.0.1',
  'PORT=3000',
  'TALKBYTE_DATA=.talkbyte/postgres',
  ''
].join('\n');
await writeFile(resolve(configDir, 'talkbyte.env'), defaults, { flag: 'wx', mode: 0o600 });
console.log('Configuração criada. Para manter o banco junto da configuração privada, ajuste TALKBYTE_DATA para:');
console.log(dataDir);
