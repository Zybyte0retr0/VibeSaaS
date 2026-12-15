import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byteCapacity, encodeQr, formatBits, interleave, maxVersion, penalty, qrSvg, reedSolomon, versionBits } from '../apps/web/src/qr.ts';
import { otpauthUri } from '../apps/web/src/two-factor.ts';
import { decodeQr, formatTableM, parseMatrix, versionTable } from './qr-decode.ts';

// Codificador de QR próprio. Fontes dos vetores: ISO/IEC 18004:2015 (tabela de formato nível M, tabela D.1 de versão, tabelas de blocos)
// e o exemplo "HELLO WORLD" 1-Q do tutorial de Reed-Solomon do Thonky (13 codewords de dados e 13 de correção).
// O decodificador de tests/qr-decode.ts não importa o codificador: lê formato, versão, máscara, intercalação e síndromes.

test('Reed-Solomon: vetor HELLO WORLD (1-Q) e correção nula para dados que já são codeword', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236];
  assert.deepEqual(reedSolomon(data, 13), [168, 72, 22, 82, 217, 54, 156, 0, 46, 15, 180, 122, 16]);
  assert.deepEqual(reedSolomon([], 5), [0, 0, 0, 0, 0]);
});

test('formato nível M e versão: tabelas da ISO 18004', () => {
  for (let mask = 0; mask < 8; mask++) assert.equal(formatBits(mask).toString(2).padStart(15, '0'), formatTableM[mask], `máscara ${mask}`);
  for (const [version, bits] of Object.entries(versionTable)) assert.equal(versionBits(Number(version)).toString(2).padStart(18, '0'), bits, `versão ${version}`);
});

test('capacidade em modo byte nível M por versão (tabela 7)', () => {
  assert.deepEqual(Array.from({ length: maxVersion }, (_, i) => byteCapacity(i + 1)), [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
});

test('intercalação: total de codewords por versão e ordem em blocos desiguais', () => {
  const totals = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
  const data = [16, 28, 44, 64, 86, 108, 124, 154, 182, 216];
  totals.forEach((total, index) => assert.equal(interleave(Array.from({ length: data[index] }, (_, i) => i & 255), index + 1).length, total));
  // Versão 8: grupo 1 com 38 e grupo 2 com 39: a posição 38 do fluxo vem só dos blocos longos (índices 2 e 3).
  const words = Array.from({ length: 154 }, (_, i) => i);
  const out = interleave(words, 8);
  assert.deepEqual(out.slice(0, 4), [0, 38, 76, 115]);
  assert.deepEqual(out.slice(152, 154), [114, 153]);
});

test('round trip: todas as versões, nos limites de capacidade, com a correção de erro conferida', () => {
  for (let version = 1; version <= maxVersion; version++) {
    const lengths = new Set([byteCapacity(version), version === 1 ? 1 : byteCapacity(version - 1) + 1]);
    for (const length of lengths) {
      const text = Array.from({ length }, (_, i) => String.fromCharCode(33 + ((i * 7 + version) % 90))).join('');
      const code = encodeQr(text);
      assert.equal(code.version, version, `versão para ${length} bytes`);
      const decoded = decodeQr(code.modules);
      assert.equal(decoded.errors, 0);
      assert.equal(decoded.mask, code.mask);
      assert.equal(decoded.text, text, `v${version} ${length} bytes`);
    }
  }
  assert.throws(() => encodeQr('x'.repeat(byteCapacity(maxVersion) + 1)), RangeError);
});

test('round trip: UTF-8 e a URI otpauth real (todos os tamanhos de usuário)', () => {
  assert.equal(decodeQr(encodeQr('Ação — çãõ ✓ 日本').modules).text, 'Ação — çãõ ✓ 日本');
  for (const name of ['dev', 'maria-silva-dev', 'a'.repeat(40)]) {
    const uri = otpauthUri('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', name);
    const decoded = decodeQr(encodeQr(uri).modules);
    assert.equal(decoded.text, uri);
    assert.equal(decoded.errors, 0);
  }
});

test('módulos corrompidos são detectados pelas síndromes de Reed-Solomon', () => {
  const code = encodeQr('otpauth://totp/TalkByte:dev?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=TalkByte');
  const flipped = code.modules.map(row => [...row]);
  for (const [x, y] of [[20, 20], [21, 20], [22, 21]]) flipped[y][x] = !flipped[y][x];
  assert.ok(decodeQr(flipped).errors > 0);
  const broken = code.modules.map(row => [...row]);
  broken[8][0] = !broken[8][0];
  assert.throws(() => decodeQr(broken), /formato/);
});

test('padrões fixos: localizadores, temporização e módulo escuro; máscara com penalidade mínima', () => {
  const code = encodeQr('TalkByte');
  const { modules, size } = code;
  assert.equal(size, 21);
  for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    for (let d = 0; d < 7; d++) for (let e = 0; e < 7; e++) {
      const edge = d === 0 || d === 6 || e === 0 || e === 6, core = d >= 2 && d <= 4 && e >= 2 && e <= 4;
      assert.equal(modules[oy + d][ox + e], edge || core);
    }
  }
  for (let i = 8; i < size - 8; i++) { assert.equal(modules[6][i], i % 2 === 0); assert.equal(modules[i][6], i % 2 === 0); }
  assert.equal(modules[size - 8][8], true);
  assert.ok(penalty(modules) > 0);
  // Determinismo e sensibilidade: o mesmo texto dá a mesma matriz; texto diferente, outra.
  assert.deepEqual(encodeQr('TalkByte').modules, modules);
  assert.notDeepEqual(encodeQr('TalkByte2').modules, modules);
});

test('SVG: atributos estáticos, sem script nem estilo inline, rótulo escapado', () => {
  const svg = qrSvg('otpauth://totp/TalkByte:dev?secret=ABC', 'QR "A" <b>');
  assert.match(svg, /^<svg class="qr" xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 \d+ \d+" role="img" aria-label="QR &#34;A&#34; &#60;b&#62;"/);
  assert.doesNotMatch(svg, /<script|style=|on\w+=|href=/i);
  assert.equal(parseMatrix('#.\n.#').length, 2);
});
