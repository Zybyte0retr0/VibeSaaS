import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmod, link, mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

// Cofre de segredos do servidor: cifra em repouso valores que o servidor precisa ler de volta (hoje, o segredo TOTP).
// AES-256-GCM, nonce aleatório de 12 bytes e formato versionado `v1:<keyId>:<nonce>:<ct>:<tag>` (base64url; keyId em hex).
// O contexto (AAD, ex.: "totp:<conta>") amarra o valor ao dono: trocar o valor de uma conta por outro não decifra.
// Nenhuma mensagem de erro carrega chave, texto claro ou valor cifrado.

export class SecretKeyError extends Error {
  constructor(message: string) { super(message); this.name = 'SecretKeyError'; }
}

/** Chave ausente (arquivo apagado, sem TALKBYTE_SECRET_KEY) enquanto o banco guarda segredos cifrados. */
export class SecretKeyMissing extends SecretKeyError {}
/** Modo degradado: o servidor abre, mas o que depende dos segredos falha fechado com esta mensagem ao usuário. */
export class SecretUnavailable extends SecretKeyError {}

export const missingKeyNotice = `A verificação em duas etapas está indisponível neste servidor: a chave de segredos não foi encontrada. Peça ao administrador para restaurar server-secret.key.`;
export const wrongKeyNotice = `A verificação em duas etapas está indisponível neste servidor: a chave de segredos não confere com a que cifrou os segredos gravados. Peça ao administrador para restaurar a server-secret.key original.`;

const keyBytes = 32;
const sealedPattern = /^v1:([0-9a-f]{8}):([A-Za-z0-9_-]{16}):([A-Za-z0-9_-]*):([A-Za-z0-9_-]{22})$/;
export const sealedSqlPattern = '^v1:[0-9a-f]{8}:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]*:[A-Za-z0-9_-]{22}$';
export const keyFileName = 'server-secret.key';
export const oldKeyFileName = 'server-secret.old.key';

const idOf = (key: Buffer) => createHash('sha256').update(key).digest('hex').slice(0, 8);

export class SecretBox {
  readonly keyId: string;
  readonly #current: Buffer;
  readonly #keys = new Map<string, Buffer>();
  #reason: string | undefined;

  constructor(key: Buffer, older: Buffer[] = []) {
    for (const item of [key, ...older]) {
      if (item.length !== keyBytes) throw new SecretKeyError('A chave do servidor precisa ter 32 bytes.');
    }
    this.#current = Buffer.from(key);
    this.keyId = idOf(key);
    for (const item of older) this.#keys.set(idOf(item), Buffer.from(item));
    this.#keys.set(this.keyId, this.#current);
  }

  /** Cofre sem chave utilizável: seal/open falham com SecretUnavailable(`notice`). Nada é lido nem reescrito. */
  static unavailable(notice: string) {
    const box = new SecretBox(randomBytes(keyBytes));
    box.#reason = notice;
    return box;
  }
  get degraded() { return this.#reason !== undefined; }
  knows(keyId: string) { return this.#keys.has(keyId); }

  /** Chave aleatória só da memória: bancos em memória e testes. Nada decifra depois do processo. */
  static ephemeral() { return new SecretBox(randomBytes(keyBytes)); }

  static isSealed(value: string) { return sealedPattern.test(value); }
  /** Sem o prefixo de chave atual: texto claro (migração) ou cifrado com chave antiga (rotação). */
  needsSeal(value: string) { return !value.startsWith(`v1:${this.keyId}:`); }

  seal(plain: string, context: string) {
    if (this.#reason) throw new SecretUnavailable(this.#reason);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#current, nonce);
    cipher.setAAD(Buffer.from(context));
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const b = (value: Buffer) => value.toString('base64url');
    return `v1:${this.keyId}:${b(nonce)}:${b(data)}:${b(cipher.getAuthTag())}`;
  }

  open(sealed: string, context: string) {
    if (this.#reason) throw new SecretUnavailable(this.#reason);
    const match = sealedPattern.exec(sealed);
    if (!match) throw new SecretKeyError('Segredo cifrado em formato inválido.');
    const key = this.#keys.get(match[1]);
    if (!key) {
      throw new SecretKeyError(`A chave do servidor (${this.keyId}) não confere com a que cifrou os segredos gravados (${match[1]}). `
        + `Restaure ${keyFileName} ou TALKBYTE_SECRET_KEY originais, ou informe a antiga em ${oldKeyFileName} ou TALKBYTE_SECRET_KEY_OLD.`);
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(match[2], 'base64url'));
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(Buffer.from(match[4], 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(match[3], 'base64url')), decipher.final()]).toString('utf8');
    } catch {
      throw new SecretKeyError('Segredo cifrado adulterado ou fora do seu contexto.');
    }
  }
}

function parseKey(text: string, origin: string) {
  const value = text.trim();
  const key = /^[A-Za-z0-9+/_-]{43}=?$/.test(value) ? Buffer.from(value, 'base64') : undefined;
  if (key?.length !== keyBytes) throw new SecretKeyError(`${origin} inválida: esperado base64 de 32 bytes.`);
  return key;
}

async function readKeyFile(path: string) {
  if (process.platform !== 'win32') {
    const info = await stat(path);
    if (info.mode & 0o077) {
      await chmod(path, 0o600).catch(() => undefined);
      if ((await stat(path)).mode & 0o077) throw new SecretKeyError(`${path} está legível por outros usuários; ajuste para 0600.`);
    }
  }
  return parseKey(await readFile(path, 'utf8'), keyFileName);
}

// Cria sem sobrescrever: grava num temporário 0600 e publica com link() (falha com EEXIST se outro processo chegou antes).
async function createKeyFile(dir: string, path: string) {
  const text = `${randomBytes(keyBytes).toString('base64')}\n`;
  const temp = join(dir, `.${keyFileName}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await link(temp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      // Sistema de arquivos sem link(): cria direto, ainda com O_EXCL.
      await unlink(temp).catch(() => undefined);
      const direct = await open(path, 'wx', 0o600);
      try { await direct.writeFile(text); await direct.sync(); } finally { await direct.close(); }
      return;
    }
  }
  await unlink(temp).catch(() => undefined);
}

/**
 * Chave atual: TALKBYTE_SECRET_KEY (base64) quando definida, para vários processos sobre o mesmo PostgreSQL; senão o arquivo
 * `server-secret.key` em `dir`, criado 0600 na primeira abertura. Antigas (rotação): TALKBYTE_SECRET_KEY_OLD (separadas por vírgula)
 * ou `server-secret.old.key` (uma por linha). A chave não é apagada nem sobrescrita aqui.
 */
export async function loadSecretBox(dir: string | undefined, env: NodeJS.ProcessEnv = process.env, create = true) {
  let key: Buffer;
  if (env.TALKBYTE_SECRET_KEY) key = parseKey(env.TALKBYTE_SECRET_KEY, 'TALKBYTE_SECRET_KEY');
  else if (dir === undefined) throw new SecretKeyError('Defina TALKBYTE_SECRET_KEY ou o diretório da chave do servidor.');
  else {
    if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, keyFileName);
    key = await readKeyFile(path).catch(async error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (!create) throw new SecretKeyMissing(missingKeyNotice);
      await createKeyFile(dir, path);
      return readKeyFile(path);
    });
  }
  const older: string[] = [];
  if (env.TALKBYTE_SECRET_KEY_OLD) older.push(...env.TALKBYTE_SECRET_KEY_OLD.split(','));
  else if (dir !== undefined) {
    const text = await readFile(join(dir, oldKeyFileName), 'utf8').catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    });
    older.push(...text.split('\n'));
  }
  return new SecretBox(key, older.filter(item => item.trim()).map(item => parseKey(item, 'Chave antiga')));
}
