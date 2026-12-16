import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

// Autenticador virtual para os testes: gera chaves de teste, monta clientDataJSON, authenticatorData e objeto de atestação "none"
// e assina com node:crypto. Nenhuma chave real. Serve ao teste do verificador (webauthn.test.ts) e às rotas (passkeys.test.ts).

export const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

// CBOR mínimo para montar vetores (o decodificador do servidor é outro código, de propósito).
export function cbor(value: unknown): Buffer {
  const head = (major: number, n: number) => {
    if (n < 24) return Buffer.from([major << 5 | n]);
    if (n < 256) return Buffer.from([major << 5 | 24, n]);
    if (n < 65536) return Buffer.from([major << 5 | 25, n >> 8, n & 255]);
    const out = Buffer.alloc(5); out[0] = major << 5 | 26; out.writeUInt32BE(n, 1); return out;
  };
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') { const text = Buffer.from(value); return Buffer.concat([head(3, text.length), text]); }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  throw new Error('tipo sem CBOR');
}

export type Flags = { up?: boolean; uv?: boolean; be?: boolean; bs?: boolean };
const flagByte = (flags: Flags, attested: boolean) => (flags.up === false ? 0 : 1) | (flags.uv === false ? 0 : 4) | (flags.be ? 8 : 0) | (flags.bs ? 16 : 0) | (attested ? 64 : 0);

export class VirtualAuthenticator {
  alg: 'es256' | 'rs256';
  id = randomBytes(32);
  counter = 0;
  counts = true;
  privateKey: KeyObject;
  publicKey: KeyObject;
  rpId: string;
  handle: Buffer | undefined;
  constructor(rpId: string, alg: 'es256' | 'rs256' = 'es256') {
    this.rpId = rpId; this.alg = alg;
    const pair = alg === 'es256' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: 2048 });
    this.privateKey = pair.privateKey; this.publicKey = pair.publicKey;
  }
  cose(): Map<number, unknown> {
    const jwk = this.publicKey.export({ format: 'jwk' }) as Record<string, string>;
    return this.alg === 'es256'
      ? new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]])
      : new Map<number, unknown>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n, 'base64url')], [-2, Buffer.from(jwk.e, 'base64url')]]);
  }
  rpHash(rpId = this.rpId) { return createHash('sha256').update(rpId).digest(); }
  clientData(type: 'webauthn.create' | 'webauthn.get', challenge: string, origin: string, extra: Record<string, unknown> = {}) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...extra }));
  }
  authData(flags: Flags, attested: boolean, rpId = this.rpId, count = this.counter) {
    const counter = Buffer.alloc(4); counter.writeUInt32BE(count);
    const parts: Buffer[] = [this.rpHash(rpId), Buffer.from([flagByte(flags, attested)]), counter];
    if (attested) {
      const length = Buffer.alloc(2); length.writeUInt16BE(this.id.length);
      parts.push(Buffer.alloc(16), length, this.id, cbor(this.cose()));
    }
    return Buffer.concat(parts);
  }
  create(challenge: string, origin: string, options: { flags?: Flags; rpId?: string; fmt?: string; clientExtra?: Record<string, unknown>; type?: 'webauthn.create' | 'webauthn.get'; count?: number } = {}) {
    const clientDataJSON = this.clientData(options.type ?? 'webauthn.create', challenge, origin, options.clientExtra);
    if (this.counts) this.counter = options.count ?? 0;
    const authData = this.authData(options.flags ?? {}, true, options.rpId, options.count ?? 0);
    const attestationObject = cbor(new Map<string, unknown>([['fmt', options.fmt ?? 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return { id: b64u(this.id), clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject) };
  }
  get(challenge: string, origin: string, options: { flags?: Flags; rpId?: string; count?: number; clientExtra?: Record<string, unknown>; type?: 'webauthn.create' | 'webauthn.get'; user?: boolean; tamper?: boolean } = {}) {
    if (this.counts) this.counter = options.count ?? this.counter + 1;
    const clientData = this.clientData(options.type ?? 'webauthn.get', challenge, origin, options.clientExtra);
    const authData = this.authData(options.flags ?? {}, false, options.rpId, this.counts ? this.counter : 0);
    const data = Buffer.concat([authData, createHash('sha256').update(clientData).digest()]);
    const signature = this.alg === 'es256' ? sign('sha256', data, { key: this.privateKey, dsaEncoding: 'der' }) : sign('sha256', data, this.privateKey);
    if (options.tamper) signature[signature.length - 1] ^= 1;
    return { id: b64u(this.id), clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature),
      userHandle: options.user && this.handle ? b64u(this.handle) : '' };
  }
}
