// Decodificador de QR só para testes (ISO/IEC 18004, nível M, versões 1 a 10, modo byte). Escrito do lado da leitura, sem importar
// nada de apps/web/src/qr.ts: usa as tabelas literais da norma (tabelas de formato e versão) e confere a correção de erro
// pelas síndromes de Reed-Solomon. Serve para provar que a matriz gerada é legível, não para ler fotos.

// Tabela 25 da ISO 18004: informação de formato de nível M para as máscaras 0 a 7 (15 bits, já com XOR 101010000010010).
export const formatTableM = ['101010000010010', '101000100100101', '101111001111100', '101101101001011',
  '100010111111001', '100000011001110', '100111110010111', '100101010100000'];
// Tabela D.1: informação de versão (18 bits) das versões 7 a 10.
export const versionTable: Record<number, string> = { 7: '000111110010010100', 8: '001000010110111100', 9: '001001101010011001', 10: '001010010011010011' };

const blocksM: Record<number, { ec: number; groups: [number, number][] }> = {
  1: { ec: 10, groups: [[1, 16]] }, 2: { ec: 16, groups: [[1, 28]] }, 3: { ec: 26, groups: [[1, 44]] }, 4: { ec: 18, groups: [[2, 32]] },
  5: { ec: 24, groups: [[2, 43]] }, 6: { ec: 16, groups: [[4, 27]] }, 7: { ec: 18, groups: [[4, 31]] },
  8: { ec: 22, groups: [[2, 38], [2, 39]] }, 9: { ec: 22, groups: [[3, 36], [2, 37]] }, 10: { ec: 26, groups: [[4, 43], [1, 44]] }
};
const alignmentCentres: Record<number, number[]> = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };

const exp: number[] = [];
const log: number[] = [];
for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x = (x << 1) ^ (x & 128 ? 0x11d : 0); }
const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : exp[(log[a] + log[b]) % 255]);

const isFunction = (size: number, version: number, x: number, y: number) => {
  if (x === 6 || y === 6) return true;
  if ((x < 9 && y < 9) || (x >= size - 8 && y < 9) || (x < 9 && y >= size - 8)) return true;
  if (version >= 7 && ((x >= size - 11 && x < size - 8 && y < 6) || (y >= size - 11 && y < size - 8 && x < 6))) return true;
  const centres = alignmentCentres[version];
  for (const cx of centres) for (const cy of centres) {
    const onFinder = (cx === 6 && cy === 6) || (cx === 6 && cy === centres.at(-1)) || (cx === centres.at(-1) && cy === 6);
    if (!onFinder && Math.abs(x - cx) <= 2 && Math.abs(y - cy) <= 2) return true;
  }
  return false;
};

const maskTest = [
  (i: number, j: number) => (i + j) % 2 === 0, (i: number) => i % 2 === 0, (_: number, j: number) => j % 3 === 0,
  (i: number, j: number) => (i + j) % 3 === 0, (i: number, j: number) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i: number, j: number) => (i * j) % 2 + (i * j) % 3 === 0, (i: number, j: number) => ((i * j) % 2 + (i * j) % 3) % 2 === 0,
  (i: number, j: number) => ((i + j) % 2 + (i * j) % 3) % 2 === 0
];

export type Decoded = { version: number; mask: number; text: string; errors: number };

export function decodeQr(modules: readonly (readonly boolean[])[]): Decoded {
  const size = modules.length;
  const version = (size - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 10) throw new Error('Tamanho de matriz inválido.');
  const at = (x: number, y: number) => (modules[y][x] ? '1' : '0');
  // Formato: duas cópias (lidas do MSB ao LSB conforme a figura 25) e a mais próxima da tabela.
  const copyA = [at(8, 0), at(8, 1), at(8, 2), at(8, 3), at(8, 4), at(8, 5), at(8, 7), at(8, 8), at(7, 8), at(5, 8), at(4, 8), at(3, 8), at(2, 8), at(1, 8), at(0, 8)];
  const copyB = [at(size - 1, 8), at(size - 2, 8), at(size - 3, 8), at(size - 4, 8), at(size - 5, 8), at(size - 6, 8), at(size - 7, 8), at(size - 8, 8),
    at(8, size - 7), at(8, size - 6), at(8, size - 5), at(8, size - 4), at(8, size - 3), at(8, size - 2), at(8, size - 1)];
  // Cada cópia lista os bits do menos significativo (índice 0) ao mais significativo.
  const word = (bits: string[]) => bits.slice().reverse().join('');
  const mask = formatTableM.findIndex(entry => entry === word(copyA));
  if (mask < 0 || word(copyB) !== formatTableM[mask]) throw new Error('Informação de formato inválida ou diferente entre as cópias.');
  if (modules[size - 8][8] !== true) throw new Error('Módulo escuro ausente.');
  if (version >= 7) {
    const bits: string[] = [];
    for (let i = 0; i < 18; i++) bits.push(at(size - 11 + (i % 3), Math.floor(i / 3)));
    const mirror: string[] = [];
    for (let i = 0; i < 18; i++) mirror.push(at(Math.floor(i / 3), size - 11 + (i % 3)));
    if (word(bits) !== versionTable[version] || word(mirror) !== versionTable[version]) throw new Error('Informação de versão inválida.');
  }
  // Leitura em zigue-zague, de baixo para cima na primeira dupla de colunas, desfazendo a máscara.
  const bitsRead: number[] = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    const column = right === 6 ? 5 : right;
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (const x of [column, column - 1]) {
        if (isFunction(size, version, x, y)) continue;
        bitsRead.push(Number(modules[y][x]) ^ Number(maskTest[mask](y, x)));
      }
    }
    upward = !upward;
  }
  const { ec, groups } = blocksM[version];
  const blockLengths = groups.flatMap(([count, data]) => Array<number>(count).fill(data));
  const total = blockLengths.reduce((a, b) => a + b, 0) + ec * blockLengths.length;
  const words: number[] = [];
  for (let i = 0; i < total; i++) words.push(parseInt(bitsRead.slice(i * 8, i * 8 + 8).join(''), 2));
  // Desintercala: dados coluna a coluna (blocos curtos terminam antes), depois a correção.
  const blocks = blockLengths.map(() => [] as number[]);
  let cursor = 0;
  for (let i = 0; i < Math.max(...blockLengths); i++) for (let b = 0; b < blocks.length; b++) if (i < blockLengths[b]) blocks[b].push(words[cursor++]);
  const parity = blockLengths.map(() => [] as number[]);
  for (let i = 0; i < ec; i++) for (let b = 0; b < blocks.length; b++) parity[b].push(words[cursor++]);
  let errors = 0;
  const data: number[] = [];
  blocks.forEach((block, b) => {
    const codeword = [...block, ...parity[b]];
    for (let root = 0; root < ec; root++) {
      let syndrome = 0;
      for (const value of codeword) syndrome = mul(syndrome, exp[root]) ^ value;
      if (syndrome !== 0) errors++;
    }
    data.push(...block);
  });
  if (errors) return { version, mask, text: '', errors };
  const bits = data.flatMap(value => value.toString(2).padStart(8, '0').split('').map(Number));
  const take = (length: number) => { const value = parseInt(bits.splice(0, length).join('') || '0', 2); return value; };
  if (take(4) !== 0b0100) throw new Error('Só o modo byte é suportado.');
  const length = take(version < 10 ? 8 : 16);
  const bytes = Uint8Array.from({ length }, () => take(8));
  return { version, mask, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), errors };
}

/** Lê uma matriz de texto ('#' escuro, '.' claro) como a que o teste de navegador extrai do SVG renderizado. */
export const parseMatrix = (rows: string) => rows.trim().split('\n').map(line => [...line.trim()].map(char => char === '#'));
