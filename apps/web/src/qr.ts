// Codificador de QR Code próprio (ISO/IEC 18004), sem dependência: modo byte (UTF-8), correção de erro M, versões 1 a 10
// (até 213 bytes), as oito máscaras com a pontuação de penalidade do padrão, informação de formato (BCH 15,5) e de versão
// (BCH 18,6). Serve ao QR de ativação da verificação em duas etapas (otpauth://). O texto nunca é registrado nem guardado em cache.
// Fontes das tabelas: ISO/IEC 18004:2015, tabelas 7 (capacidade e blocos de correção), 9 (posição dos alinhamentos) e as
// cláusulas 7.9 (Reed-Solomon em GF(256), polinômio 0x11D) e 7.10 (formato e versão). tests/qr.test.ts confere cada uma.

type Block = { count: number; data: number };
// Nível M, versões 1..10: codewords de correção por bloco e grupos de blocos (contagem, codewords de dados).
const levelM: { ec: number; blocks: Block[]; align: number[] }[] = [
  { ec: 10, blocks: [{ count: 1, data: 16 }], align: [] },
  { ec: 16, blocks: [{ count: 1, data: 28 }], align: [6, 18] },
  { ec: 26, blocks: [{ count: 1, data: 44 }], align: [6, 22] },
  { ec: 18, blocks: [{ count: 2, data: 32 }], align: [6, 26] },
  { ec: 24, blocks: [{ count: 2, data: 43 }], align: [6, 30] },
  { ec: 16, blocks: [{ count: 4, data: 27 }], align: [6, 34] },
  { ec: 18, blocks: [{ count: 4, data: 31 }], align: [6, 22, 38] },
  { ec: 22, blocks: [{ count: 2, data: 38 }, { count: 2, data: 39 }], align: [6, 24, 42] },
  { ec: 22, blocks: [{ count: 3, data: 36 }, { count: 2, data: 37 }], align: [6, 26, 46] },
  { ec: 26, blocks: [{ count: 4, data: 43 }, { count: 1, data: 44 }], align: [6, 28, 50] }
];
export const maxVersion = levelM.length;
const dataCodewords = (version: number) => levelM[version - 1].blocks.reduce((sum, block) => sum + block.count * block.data, 0);
/** Bytes que cabem no modo byte (cabeçalho: 4 bits de modo + 8 bits de contagem até a versão 9, 16 depois). */
export const byteCapacity = (version: number) => Math.floor((dataCodewords(version) * 8 - 4 - (version < 10 ? 8 : 16)) / 8);

// ---- Reed-Solomon em GF(256), x^8+x^4+x^3+x^2+1 -------------------------------------------------------------------------
const exp = new Uint8Array(512);
const log = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  exp[i] = x; log[x] = i;
  x <<= 1;
  if (x & 256) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
const multiply = (a: number, b: number) => (a && b ? exp[log[a] + log[b]] : 0);

function generator(degree: number) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    poly.forEach((coefficient, index) => {
      next[index] ^= coefficient;
      next[index + 1] ^= multiply(coefficient, exp[i]);
    });
    poly = next;
  }
  return poly;
}

/** Resto da divisão de data(x)·x^n pelo gerador de grau n: os n codewords de correção. */
export function reedSolomon(data: readonly number[], n: number) {
  const poly = generator(n);
  const remainder = new Array<number>(n).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift()!;
    remainder.push(0);
    for (let i = 0; i < n; i++) remainder[i] ^= multiply(poly[i + 1], factor);
  }
  return remainder;
}

// ---- Formato e versão ---------------------------------------------------------------------------------------------------
/** 15 bits de formato para nível M (bits 00) e a máscara dada: BCH(15,5) com gerador 0x537, XOR 0x5412. */
export function formatBits(mask: number) {
  const data = (0b00 << 3) | mask;
  let rest = data;
  for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
  return ((data << 10) | rest) ^ 0x5412;
}
/** 18 bits de versão (só versões 7 ou mais): BCH(18,6) com gerador 0x1F25. */
export function versionBits(version: number) {
  let rest = version;
  for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
  return (version << 12) | rest;
}

// ---- Fluxo de dados -----------------------------------------------------------------------------------------------------
function dataStream(bytes: Uint8Array, version: number) {
  const bits: number[] = [];
  const push = (value: number, length: number) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  const capacity = dataCodewords(version) * 8;
  push(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  const words: number[] = [];
  for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; words.length < dataCodewords(version); pad ^= 0xec ^ 0x11) words.push(pad);
  return words;
}

/** Divide em blocos, calcula a correção de cada um e intercala (dados coluna a coluna, depois a correção). */
export function interleave(words: readonly number[], version: number) {
  const { ec, blocks } = levelM[version - 1];
  const data: number[][] = [];
  let at = 0;
  for (const group of blocks) for (let i = 0; i < group.count; i++) { data.push(words.slice(at, at + group.data)); at += group.data; }
  const parity = data.map(block => reedSolomon(block, ec));
  const out: number[] = [];
  const longest = Math.max(...data.map(block => block.length));
  for (let i = 0; i < longest; i++) for (const block of data) if (i < block.length) out.push(block[i]);
  for (let i = 0; i < ec; i++) for (const block of parity) out.push(block[i]);
  return out;
}

// ---- Matriz -------------------------------------------------------------------------------------------------------------
const masks: ((row: number, column: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  r => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

class Grid {
  readonly size: number;
  readonly cells: boolean[][];
  readonly fixed: boolean[][];
  constructor(version: number) {
    this.size = 17 + 4 * version;
    this.cells = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.fixed = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }
  set(x: number, y: number, dark: boolean) { this.cells[y][x] = dark; this.fixed[y][x] = true; }
}

function finder(grid: Grid, cx: number, cy: number) {
  for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    const x = cx + dx, y = cy + dy;
    if (x < 0 || y < 0 || x >= grid.size || y >= grid.size) continue;
    const distance = Math.max(Math.abs(dx), Math.abs(dy));
    grid.set(x, y, distance !== 2 && distance !== 4);
  }
}

function drawFormat(grid: Grid, mask: number) {
  const bits = formatBits(mask);
  const bit = (i: number) => ((bits >>> i) & 1) === 1;
  const size = grid.size;
  for (let i = 0; i <= 5; i++) grid.set(8, i, bit(i));
  grid.set(8, 7, bit(6)); grid.set(8, 8, bit(7)); grid.set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) grid.set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) grid.set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) grid.set(8, size - 15 + i, bit(i));
  grid.set(8, size - 8, true); // módulo escuro fixo
}

function buildFunctionPatterns(version: number, mask: number) {
  const grid = new Grid(version);
  const size = grid.size;
  for (let i = 0; i < size; i++) { grid.set(6, i, i % 2 === 0); grid.set(i, 6, i % 2 === 0); }
  finder(grid, 3, 3); finder(grid, size - 4, 3); finder(grid, 3, size - 4);
  const align = levelM[version - 1].align;
  for (const cy of align) for (const cx of align) {
    const corner = (cx === 6 && cy === 6) || (cx === 6 && cy === align[align.length - 1]) || (cx === align[align.length - 1] && cy === 6);
    if (corner) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) grid.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  drawFormat(grid, mask);
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3), b = Math.floor(i / 3);
      grid.set(a, b, dark); grid.set(b, a, dark);
    }
  }
  return grid;
}

function place(grid: Grid, codewords: readonly number[]) {
  const size = grid.size;
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical++) for (let j = 0; j < 2; j++) {
      const x = right - j;
      const y = ((right + 1) & 2) === 0 ? size - 1 - vertical : vertical;
      if (!grid.fixed[y][x] && index < codewords.length * 8) {
        grid.cells[y][x] = ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) === 1;
        index++;
      }
    }
  }
}

// Pontuação do padrão (cláusula 7.8.3): sequências de 5 ou mais, blocos 2x2, padrões 1:1:3:1:1 com 4 claros e proporção de escuros.
export function penalty(cells: readonly (readonly boolean[])[]) {
  const size = cells.length;
  let score = 0;
  const lines = [...cells.map(row => [...row]), ...Array.from({ length: size }, (_, x) => cells.map(row => row[x]))];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) { run++; continue; }
      if (run >= 5) score += 3 + run - 5;
      run = 1;
    }
    const text = line.map(bit => (bit ? '1' : '0')).join('');
    for (const pattern of ['10111010000', '00001011101']) {
      for (let at = text.indexOf(pattern); at >= 0; at = text.indexOf(pattern, at + 1)) score += 40;
    }
  }
  for (let y = 0; y + 1 < size; y++) for (let x = 0; x + 1 < size; x++) {
    if (cells[y][x] === cells[y][x + 1] && cells[y][x] === cells[y + 1][x] && cells[y][x] === cells[y + 1][x + 1]) score += 3;
  }
  const dark = cells.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
  score += 10 * Math.floor(Math.abs(dark * 100 / (size * size) - 50) / 5);
  return score;
}

export type QrCode = { version: number; size: number; mask: number; modules: boolean[][] };

export function encodeQr(text: string): QrCode {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= maxVersion && bytes.length > byteCapacity(version)) version++;
  if (version > maxVersion) throw new RangeError(`Texto longo demais para o QR (${bytes.length} bytes; o máximo é ${byteCapacity(maxVersion)}).`);
  const codewords = interleave(dataStream(bytes, version), version);
  let best: QrCode | undefined;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const grid = buildFunctionPatterns(version, mask);
    place(grid, codewords);
    for (let y = 0; y < grid.size; y++) for (let x = 0; x < grid.size; x++) {
      if (!grid.fixed[y][x] && masks[mask](y, x)) grid.cells[y][x] = !grid.cells[y][x];
    }
    const score = penalty(grid.cells);
    if (score < bestScore) { bestScore = score; best = { version, size: grid.size, mask, modules: grid.cells }; }
  }
  return best!;
}

const quiet = 4;

/** SVG inline: fundo claro, módulos escuros em um único path (uma faixa por sequência horizontal). Só atributos estáticos. */
export function qrSvg(text: string, label: string, className = 'qr') {
  const code = encodeQr(text);
  const total = code.size + quiet * 2;
  let path = '';
  for (let y = 0; y < code.size; y++) {
    for (let x = 0; x < code.size; x++) {
      if (!code.modules[y][x]) continue;
      let end = x;
      while (end + 1 < code.size && code.modules[y][end + 1]) end++;
      path += `M${x + quiet} ${y + quiet}h${end - x + 1}v1h${x - end - 1}z`;
      x = end;
    }
  }
  const safe = label.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
  return `<svg class="${className}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${safe}" focusable="false" shape-rendering="crispEdges">`
    + `<rect width="${total}" height="${total}" fill="#fff"/><path fill="#000" d="${path}"/></svg>`;
}
