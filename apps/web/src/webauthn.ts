import { createHash, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

// WebAuthn (nível 2) sem dependência: CBOR mínimo, COSE (ES256 e RS256), clientDataJSON, authenticatorData e verificação de assinatura com node:crypto.
// Só este módulo conhece o formato binário; passkeys.ts cuida do banco. Nada aqui lê rede, relógio ou ambiente.
// Atestação: ignorada de propósito (attestation "none"). Qualquer fmt é aceito como se fosse "none" e a attStmt NUNCA gera confiança;
// o servidor não distingue modelo de autenticador nem exige AAGUID.

export class WebAuthnError extends Error {}
const fail = (message: string): never => { throw new WebAuthnError(message); };

// ---- base64url estrito -------------------------------------------------------------------------------------------------
export const toB64u = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
export function fromB64u(text: unknown, max = 8192): Buffer {
  if (typeof text !== 'string' || text.length > max || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return fail('Codificação inválida.');
  return Buffer.from(text, 'base64url');
}

// ---- CBOR (RFC 8949) mínimo: inteiros, bytes, texto, lista, mapa, booleano e nulo; tamanhos definidos; sem tags nem ponto flutuante ----
export type Cbor = number | bigint | Uint8Array | string | boolean | null | Cbor[] | Map<Cbor, Cbor>;
const maxDepth = 8;
const maxItems = 256;

/** Decodifica UM item no início de `bytes`; devolve o valor e quantos bytes consumiu. Qualquer desvio do subconjunto lança WebAuthnError. */
export function cborDecode(bytes: Uint8Array, start = 0): { value: Cbor; end: number } {
  let at = start;
  const take = (n: number) => {
    if (n < 0 || at + n > bytes.length) return fail('CBOR truncado.');
    const part = bytes.subarray(at, at + n);
    at += n;
    return part;
  };
  const argument = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) return take(1)[0];
    if (info === 25) { const b = take(2); return b[0] << 8 | b[1]; }
    if (info === 26) { const b = take(4); return b[0] * 2 ** 24 + (b[1] << 16 | b[2] << 8 | b[3]); }
    if (info === 27) {
      const b = Buffer.from(take(8));
      const big = b.readBigUInt64BE();
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return fail('CBOR: inteiro grande demais.');
      return Number(big);
    }
    return fail('CBOR: tamanho indefinido ou reservado não é aceito.');
  };
  const item = (depth: number): Cbor => {
    if (depth > maxDepth) return fail('CBOR: aninhamento demais.');
    const initial = take(1)[0];
    const major = initial >> 5;
    const info = initial & 31;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      return fail('CBOR: valor simples não aceito.');
    }
    if (major === 6) return fail('CBOR: tags não são aceitas.');
    const n = argument(info);
    if (major === 0) return n;
    if (major === 1) return -1 - n;
    if (major === 2) return Uint8Array.from(take(n));
    if (major === 3) {
      try { return new TextDecoder('utf-8', { fatal: true }).decode(take(n)); } catch { return fail('CBOR: texto não é UTF-8.'); }
    }
    if (n > maxItems) return fail('CBOR: coleção grande demais.');
    if (major === 4) { const list: Cbor[] = []; for (let i = 0; i < n; i++) list.push(item(depth + 1)); return list; }
    const map = new Map<Cbor, Cbor>();
    for (let i = 0; i < n; i++) {
      const key = item(depth + 1);
      if (typeof key !== 'number' && typeof key !== 'string') return fail('CBOR: chave de mapa não aceita.');
      if (map.has(key)) return fail('CBOR: chave repetida.');
      map.set(key, item(depth + 1));
    }
    return map;
  };
  const value = item(0);
  return { value, end: at };
}

export function cborDecodeAll(bytes: Uint8Array): Cbor {
  const { value, end } = cborDecode(bytes);
  if (end !== bytes.length) return fail('CBOR: bytes sobrando.');
  return value;
}

// ---- COSE -> chave ----------------------------------------------------------------------------------------------------------
export const algorithms = { es256: -7, rs256: -257 } as const;
export type Alg = typeof algorithms[keyof typeof algorithms];
export type StoredKey = { alg: Alg; spki: Buffer };

const bytesOf = (map: Map<Cbor, Cbor>, key: number) => {
  const value = map.get(key);
  return value instanceof Uint8Array ? Buffer.from(value) : fail('Chave pública incompleta.');
};

/** Converte uma chave COSE (mapa CBOR) em SPKI DER. ES256: EC2, P-256, x e y de 32 bytes, ponto validado pela própria biblioteca. RS256: RSA ≥ 2048 bits. */
export function keyFromCose(cose: Cbor): StoredKey {
  if (!(cose instanceof Map)) return fail('Chave pública inválida.');
  const kty = cose.get(1), alg = cose.get(3);
  try {
    if (kty === 2 && alg === algorithms.es256) {
      if (cose.get(-1) !== 1) return fail('Curva não aceita (só P-256).');
      const x = bytesOf(cose, -2), y = bytesOf(cose, -3);
      if (x.length !== 32 || y.length !== 32) return fail('Ponto da chave inválido.');
      const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: x.toString('base64url'), y: y.toString('base64url') }, format: 'jwk' });
      return { alg: algorithms.es256, spki: key.export({ type: 'spki', format: 'der' }) };
    }
    if (kty === 3 && alg === algorithms.rs256) {
      const n = bytesOf(cose, -1), e = bytesOf(cose, -2);
      if (n.length < 256 || n.length > 512 || n[0] === 0 || e.length < 1 || e.length > 8) return fail('Chave RSA fora dos limites (mínimo de 2048 bits).');
      const key = createPublicKey({ key: { kty: 'RSA', n: n.toString('base64url'), e: e.toString('base64url') }, format: 'jwk' });
      return { alg: algorithms.rs256, spki: key.export({ type: 'spki', format: 'der' }) };
    }
  } catch (error) {
    if (error instanceof WebAuthnError) throw error;
    return fail('Chave pública inválida.');
  }
  return fail('Algoritmo não aceito (use ES256 ou RS256).');
}

/** Assinatura sobre `data`. ES256: ECDSA P-256 + SHA-256 em DER. RS256: RSASSA-PKCS1-v1_5 + SHA-256. Nunca lança: falso em qualquer problema. */
export function verifySignature(key: StoredKey, data: Uint8Array, signature: Uint8Array): boolean {
  try {
    const object: KeyObject = createPublicKey({ key: key.spki, format: 'der', type: 'spki' });
    if (key.alg === algorithms.es256) return verify('sha256', data, { key: object, dsaEncoding: 'der' }, signature);
    return verify('sha256', data, object, signature);
  } catch { return false; }
}

// ---- authenticatorData --------------------------------------------------------------------------------------------------
export type AuthData = { rpIdHash: Buffer; up: boolean; uv: boolean; be: boolean; bs: boolean; signCount: number;
  credential?: { id: Buffer; key: StoredKey } };

export function parseAuthData(data: Uint8Array, expectCredential: boolean): AuthData {
  if (data.length < 37) return fail('authenticatorData curto demais.');
  const flags = data[32];
  const result: AuthData = { rpIdHash: Buffer.from(data.subarray(0, 32)), up: (flags & 1) !== 0, uv: (flags & 4) !== 0, be: (flags & 8) !== 0,
    bs: (flags & 16) !== 0, signCount: Buffer.from(data.subarray(33, 37)).readUInt32BE() };
  const attested = (flags & 64) !== 0;
  if (attested !== expectCredential) return fail('Dados de credencial inesperados.');
  if (attested) {
    if (data.length < 55) return fail('authenticatorData sem credencial.');
    const length = data[53] << 8 | data[54];
    if (length < 16 || length > 1023 || 55 + length > data.length) return fail('Identificador de credencial inválido.');
    const id = Buffer.from(data.subarray(55, 55 + length));
    const { value, end } = cborDecode(data, 55 + length);
    const rest = data.subarray(end);
    if (rest.length && !(flags & 128)) return fail('authenticatorData com bytes sobrando.');
    result.credential = { id, key: keyFromCose(value) };
  }
  return result;
}

// ---- clientDataJSON -----------------------------------------------------------------------------------------------------
export type Expect = { type: 'webauthn.create' | 'webauthn.get'; challenge: string; origin: string };

export function checkClientData(raw: Uint8Array, expected: Expect) {
  let data: unknown;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { return fail('clientDataJSON inválido.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('clientDataJSON inválido.');
  const { type, challenge, origin, crossOrigin } = data as Record<string, unknown>;
  if (type !== expected.type) return fail('Tipo de operação inesperado.');
  if (typeof challenge !== 'string' || challenge.length !== expected.challenge.length
      || !timingSafeEqual(Buffer.from(challenge), Buffer.from(expected.challenge))) return fail('Desafio não confere.');
  if (origin !== expected.origin) return fail('Origem não confere.');
  if (crossOrigin === true) return fail('Operação entre origens não é aceita.');
}

export const rpIdHash = (rpId: string) => createHash('sha256').update(rpId).digest();

function checkRp(auth: AuthData, rpId: string) {
  if (!timingSafeEqual(auth.rpIdHash, rpIdHash(rpId))) return fail('rpId não confere.');
  if (!auth.up) return fail('Presença do usuário não confirmada.');
  if (!auth.uv) return fail('Verificação do usuário (PIN, biometria) é obrigatória.');
}

export type RegisterInput = { clientDataJSON: string; attestationObject: string };
/** Cerimônia de registro. O desafio já foi consumido pelo chamador (uso único) e vem em `challenge`. Devolve o que se guarda da credencial. */
export function verifyRegistration(input: RegisterInput, expected: { challenge: string; origin: string; rpId: string }) {
  checkClientData(fromB64u(input.clientDataJSON), { type: 'webauthn.create', challenge: expected.challenge, origin: expected.origin });
  const object = cborDecodeAll(fromB64u(input.attestationObject, 16384));
  if (!(object instanceof Map) || typeof object.get('fmt') !== 'string' || !(object.get('attStmt') instanceof Map)) return fail('Objeto de atestação inválido.');
  const authData = object.get('authData');
  if (!(authData instanceof Uint8Array)) return fail('Objeto de atestação sem authData.');
  const auth = parseAuthData(authData, true);
  checkRp(auth, expected.rpId);
  const credential = auth.credential as NonNullable<AuthData['credential']>;
  return { credentialId: credential.id, key: credential.key, signCount: auth.signCount, backedUp: auth.bs };
}

export type AssertInput = { clientDataJSON: string; authenticatorData: string; signature: string };
/** Assinatura sobre authenticatorData || SHA-256(clientDataJSON), conforme a especificação. Lança se qualquer verificação falhar. */
export function verifyAssertion(input: AssertInput, key: StoredKey, expected: { challenge: string; origin: string; rpId: string }) {
  const clientData = fromB64u(input.clientDataJSON);
  checkClientData(clientData, { type: 'webauthn.get', challenge: expected.challenge, origin: expected.origin });
  const authData = fromB64u(input.authenticatorData);
  const auth = parseAuthData(authData, false);
  checkRp(auth, expected.rpId);
  const signed = Buffer.concat([authData, createHash('sha256').update(clientData).digest()]);
  if (!verifySignature(key, signed, fromB64u(input.signature))) return fail('Assinatura inválida.');
  return { signCount: auth.signCount };
}

/** Contador: 0 e 0 é aceito (autenticadores que não contam). Se algum dos dois for maior que zero, o novo precisa ser MAIOR; senão, suspeita de clonagem. */
export const counterRegressed = (stored: number, received: number) => (stored > 0 || received > 0) && received <= stored;
