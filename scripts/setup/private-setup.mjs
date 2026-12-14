import { generateKeyPairSync, randomBytes } from 'node:crypto';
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
try {
  await writeFile(resolve(configDir, 'talkbyte.env'), defaults, { flag: 'wx', mode: 0o600 });
  console.log('Configuração criada. Para manter o banco junto da configuração privada, ajuste TALKBYTE_DATA para:');
  console.log(dataDir);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('Configuração existente preservada.');
}

// Web Push keys are generated here, once, and reused after restarts. Never commit or package them.
const pushFile = resolve(configDir, 'push-keys.json');
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = privateKey.export({ format: 'jwk' });
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
const origin = process.env.TALKBYTE_PUBLIC_ORIGIN ?? '';
const subject = process.env.TALKBYTE_PUSH_SUBJECT ?? (origin.startsWith('https://') ? new URL(origin).origin : '');
if (!/^(mailto:|https:\/\/)/.test(subject)) {
  console.log('Push desativado: defina TALKBYTE_PUSH_SUBJECT (mailto: ou https://) para gerar as chaves.');
} else {
  try {
    await writeFile(pushFile, JSON.stringify({
      publicKey: publicKey.toString('base64url'), privateKey: jwk, storageKey: randomBytes(32).toString('base64url'), subject
    }), { flag: 'wx', mode: 0o600 });
    console.log('Chaves de push criadas. Acrescente ao talkbyte.env: TALKBYTE_PUSH_KEYS=' + pushFile);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    console.log('Chaves de push existentes preservadas.');
  }
}
