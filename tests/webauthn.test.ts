import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { test } from 'node:test';
import {
  algorithms, cborDecodeAll, counterRegressed, keyFromCose, verifyAssertion, verifyRegistration, verifySignature, WebAuthnError
} from '../apps/web/src/webauthn.ts';
import { b64u, cbor, VirtualAuthenticator } from './support/virtual-authenticator.ts';

// Verificador WebAuthn próprio (webauthn.ts) contra vetores fixos e contra um autenticador virtual com chaves geradas no teste.
const origin = 'https://talkbyte.example.test';
const rpId = 'talkbyte.example.test';
const challenge = b64u(Buffer.alloc(32, 7));
const expected = { challenge, origin, rpId };
const hex = (text: string) => Buffer.from(text.replace(/\s/g, ''), 'hex');
const rejects = (work: () => unknown, pattern?: RegExp) => assert.throws(work, error => error instanceof WebAuthnError && (!pattern || pattern.test(error.message)));

test('CBOR: vetores do Apêndice A da RFC 8949', () => {
  assert.equal(cborDecodeAll(hex('00')), 0);
  assert.equal(cborDecodeAll(hex('17')), 23);
  assert.equal(cborDecodeAll(hex('1818')), 24);
  assert.equal(cborDecodeAll(hex('1864')), 100);
  assert.equal(cborDecodeAll(hex('1903e8')), 1000);
  assert.equal(cborDecodeAll(hex('1a000f4240')), 1_000_000);
  assert.equal(cborDecodeAll(hex('20')), -1);
  assert.equal(cborDecodeAll(hex('29')), -10);
  assert.equal(cborDecodeAll(hex('3863')), -100);
  assert.equal(cborDecodeAll(hex('3903e7')), -1000);
  assert.deepEqual([...cborDecodeAll(hex('4401020304')) as Uint8Array], [1, 2, 3, 4]);
  assert.equal((cborDecodeAll(hex('40')) as Uint8Array).length, 0);
  assert.equal(cborDecodeAll(hex('60')), '');
  assert.equal(cborDecodeAll(hex('6161')), 'a');
  assert.equal(cborDecodeAll(hex('6449455446')), 'IETF');
  assert.equal(cborDecodeAll(hex('62c3bc')), 'ü');
  assert.deepEqual(cborDecodeAll(hex('80')), []);
  assert.deepEqual(cborDecodeAll(hex('83010203')), [1, 2, 3]);
  assert.deepEqual(cborDecodeAll(hex('8301820203820405')), [1, [2, 3], [4, 5]]);
  assert.deepEqual([...cborDecodeAll(hex('a201020304')) as Map<number, number>], [[1, 2], [3, 4]]);
  const nested = cborDecodeAll(hex('a26161016162820203')) as Map<string, unknown>;
  assert.equal(nested.get('a'), 1);
  assert.deepEqual(nested.get('b'), [2, 3]);
  assert.equal(cborDecodeAll(hex('f4')), false);
  assert.equal(cborDecodeAll(hex('f5')), true);
  assert.equal(cborDecodeAll(hex('f6')), null);
});

test('CBOR: entradas fora do subconjunto ou malformadas são recusadas', () => {
  for (const bad of ['1c', '5f', '7f', '9f01ff', 'bf6161' + '01ff', 'c11a514b67b0', 'f90000', 'fb3ff199999999999a', 'f7', 'f0',
    '18', '1903', '44010203', '6261', '83010203' + '00', 'a2010203', 'a1' + '4101' + '01', 'a2' + '0102' + '0103', '62c328', '1b0020000000000000'])
    rejects(() => cborDecodeAll(hex(bad)));
  rejects(() => cborDecodeAll(Buffer.concat([...Array(12).fill(hex('81')), hex('00')])), /aninhamento/);
});

// Vetor fixo: RFC 6979, A.2.5 (ECDSA P-256 com SHA-256, mensagem "sample"). Chave pública (Ux, Uy) e assinatura (r, s) publicadas na RFC.
test('ES256: vetor fixo da RFC 6979 (A.2.5) verificado pelo caminho COSE -> SPKI', () => {
  const x = hex('60FED4BA255A9D31C961EB74C6356D68C049B8923B61FA6CE669622E60F29FB6');
  const y = hex('7903FE1008B8BC99A41AE9E95628BC64F2F1B20C2D7E9F5177A3C294D4462299');
  const r = hex('EFD48B2AACB6A8FD1140DD9CD45E81D69D2C877B56AAF991C34D0EA84EAF3716');
  const s = hex('F7CB1C942D657C41D436C7A1B6E29F65F3E900DBB9AFF4064DC4AB2F843ACDA8');
  const der = (n: Buffer) => { const body = n[0] & 0x80 ? Buffer.concat([Buffer.from([0]), n]) : n; return Buffer.concat([Buffer.from([2, body.length]), body]); };
  const parts = Buffer.concat([der(r), der(s)]);
  const signature = Buffer.concat([Buffer.from([0x30, parts.length]), parts]);
  const key = keyFromCose(cborDecodeAll(cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, x], [-3, y]]))));
  assert.equal(key.alg, algorithms.es256);
  assert.equal(verifySignature(key, Buffer.from('sample'), signature), true);
  assert.equal(verifySignature(key, Buffer.from('sampl3'), signature), false);
});

test('COSE: curva, algoritmo, tamanhos e ponto fora da curva', () => {
  const ok = new VirtualAuthenticator(rpId).cose();
  assert.equal(keyFromCose(new Map(ok) as never).alg, -7);
  const change = (patch: [number, unknown][]) => new Map([...ok, ...patch]) as never;
  rejects(() => keyFromCose(change([[-1, 2]])), /Curva/);
  rejects(() => keyFromCose(change([[3, -8]])), /Algoritmo/);
  rejects(() => keyFromCose(change([[-2, Buffer.alloc(31)]])), /Ponto/);
  rejects(() => keyFromCose(change([[-3, Buffer.alloc(32, 1)]])));
  rejects(() => keyFromCose('x' as never));
  const rsa = new VirtualAuthenticator(rpId, 'rs256').cose();
  assert.equal(keyFromCose(new Map(rsa) as never).alg, -257);
  rejects(() => keyFromCose(new Map([...rsa, [-1, Buffer.alloc(128, 1)]]) as never), /2048/);
  rejects(() => keyFromCose(new Map([...rsa, [-1, Buffer.concat([Buffer.from([0]), Buffer.alloc(255, 1)])]]) as never), /2048/);
});

for (const alg of ['es256', 'rs256'] as const) {
  test(`${alg}: registro e asserção completos`, () => {
    const device = new VirtualAuthenticator(rpId, alg);
    const made = verifyRegistration(device.create(challenge, origin, { flags: { bs: true, be: true } }), expected);
    assert.deepEqual(made.credentialId, device.id);
    assert.equal(made.key.alg, alg === 'es256' ? -7 : -257);
    assert.equal(made.backedUp, true);
    assert.deepEqual(createPublicKey({ key: made.key.spki, format: 'der', type: 'spki' }).export({ format: 'jwk' }), device.publicKey.export({ format: 'jwk' }));
    const signed = verifyAssertion(device.get(challenge, origin), made.key, expected);
    assert.equal(signed.signCount, 1);
    assert.equal(verifyAssertion(device.get(challenge, origin), made.key, expected).signCount, 2);
  });
}

test('registro: type, desafio, origem, crossOrigin, rpId, UP e UV são conferidos', () => {
  const device = new VirtualAuthenticator(rpId);
  rejects(() => verifyRegistration(device.create(challenge, origin, { type: 'webauthn.get' }), expected), /Tipo/);
  rejects(() => verifyRegistration(device.create(b64u(Buffer.alloc(32, 8)), origin), expected), /Desafio/);
  rejects(() => verifyRegistration(device.create(challenge, 'https://talkbyte.example.test.evil.test'), expected), /Origem/);
  rejects(() => verifyRegistration(device.create(challenge, origin + '/'), expected), /Origem/);
  rejects(() => verifyRegistration(device.create(challenge, 'http://talkbyte.example.test'), expected), /Origem/);
  rejects(() => verifyRegistration(device.create(challenge, origin, { clientExtra: { crossOrigin: true } }), expected), /entre origens/);
  rejects(() => verifyRegistration(device.create(challenge, origin, { rpId: 'evil.test' }), expected), /rpId/);
  rejects(() => verifyRegistration(device.create(challenge, origin, { flags: { up: false } }), expected), /Presença/);
  rejects(() => verifyRegistration(device.create(challenge, origin, { flags: { uv: false } }), expected), /Verificação do usuário/);
  rejects(() => verifyRegistration({ clientDataJSON: '!!', attestationObject: 'AA' }, expected));
  rejects(() => verifyRegistration({ ...device.create(challenge, origin), attestationObject: b64u(cbor(new Map([['fmt', 'none']]))) }, expected), /atestação/);
});

test('registro: qualquer fmt é tratado como "none" (a atestação não gera confiança)', () => {
  const device = new VirtualAuthenticator(rpId);
  assert.deepEqual(verifyRegistration(device.create(challenge, origin, { fmt: 'packed' }), expected).credentialId, device.id);
});

test('asserção: assinatura adulterada, desafio, origem, rpId, UV e tipo errados são recusados', () => {
  const device = new VirtualAuthenticator(rpId);
  const { key } = verifyRegistration(device.create(challenge, origin), expected);
  rejects(() => verifyAssertion(device.get(challenge, origin, { tamper: true }), key, expected), /Assinatura/);
  rejects(() => verifyAssertion(device.get(b64u(Buffer.alloc(32, 9)), origin), key, expected), /Desafio/);
  rejects(() => verifyAssertion(device.get(challenge, 'https://outro.example.test'), key, expected), /Origem/);
  rejects(() => verifyAssertion(device.get(challenge, origin, { rpId: 'evil.test' }), key, expected), /rpId/);
  rejects(() => verifyAssertion(device.get(challenge, origin, { flags: { uv: false } }), key, expected), /Verificação do usuário/);
  rejects(() => verifyAssertion(device.get(challenge, origin, { type: 'webauthn.create' }), key, expected), /Tipo/);
  // Assinatura válida de OUTRA chave.
  const other = new VirtualAuthenticator(rpId);
  rejects(() => verifyAssertion(other.get(challenge, origin), key, expected), /Assinatura/);
  // Assinatura RS256 contra chave ES256 e vice-versa.
  const rsa = new VirtualAuthenticator(rpId, 'rs256');
  rejects(() => verifyAssertion(rsa.get(challenge, origin), key, expected), /Assinatura/);
  // authenticatorData com a flag AT numa asserção.
  const asserted = device.get(challenge, origin);
  const withCredential = Buffer.from(asserted.authenticatorData, 'base64url'); withCredential[32] |= 64;
  rejects(() => verifyAssertion({ ...asserted, authenticatorData: b64u(withCredential) }, key, expected), /inesperados/);
  rejects(() => verifyAssertion({ ...asserted, authenticatorData: b64u(Buffer.alloc(36)) }, key, expected), /curto/);
});

test('contador de assinaturas: zero e zero passa; igual ou menor é suspeita de clonagem', () => {
  assert.equal(counterRegressed(0, 0), false);
  assert.equal(counterRegressed(0, 1), false);
  assert.equal(counterRegressed(5, 6), false);
  assert.equal(counterRegressed(5, 5), true);
  assert.equal(counterRegressed(5, 4), true);
  assert.equal(counterRegressed(5, 0), true);
});
