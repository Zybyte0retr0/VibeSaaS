// GIFs sintéticos para os testes: LZW sem compressão (um "clear" a cada dois pixels mantém o código em 3 bits).
export function lzw(pixels: number[], end = true) {
  const codes: number[] = [];
  pixels.forEach((pixel, index) => { if (index % 2 === 0) codes.push(4); codes.push(pixel); });
  if (end) codes.push(5);
  const out: number[] = [];
  let bits = 0, held = 0;
  for (const code of codes) {
    bits |= code << held;
    held += 3;
    while (held >= 8) { out.push(bits & 255); bits >>= 8; held -= 8; }
  }
  if (held) out.push(bits & 255);
  return Buffer.from(out);
}
export const blocks = (data: Buffer) => {
  const out: Buffer[] = [];
  for (let at = 0; at < data.length; at += 255) out.push(Buffer.from([Math.min(255, data.length - at)]), data.subarray(at, at + 255));
  return Buffer.concat([...out, Buffer.from([0])]);
};
const u16 = (value: number) => Buffer.from([value & 255, value >> 8]);
export type FrameSpec = { width?: number; height?: number; left?: number; top?: number; color?: number; delay?: number; disposal?: number; interlace?: boolean; data?: Buffer };
export const extension = (label: number, body: Buffer) => Buffer.concat([Buffer.from([0x21, label]), blocks(body)]);

export function gif(options: { width?: number; height?: number; frames?: FrameSpec[]; extra?: Buffer; tail?: Buffer; version?: string } = {}) {
  const width = options.width ?? 4, height = options.height ?? 4;
  const parts = [Buffer.from(options.version ?? 'GIF89a', 'latin1'), u16(width), u16(height), Buffer.from([0x81, 0, 0]),
    Buffer.from([255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0]), options.extra ?? Buffer.alloc(0)];
  for (const frame of options.frames ?? [{ color: 0 }]) {
    const w = frame.width ?? width, h = frame.height ?? height;
    parts.push(Buffer.from([0x21, 0xf9, 4, (frame.disposal ?? 0) << 2]), u16(frame.delay ?? 20), Buffer.from([0, 0]),
      Buffer.from([0x2c]), u16(frame.left ?? 0), u16(frame.top ?? 0), u16(w), u16(h), Buffer.from([frame.interlace ? 0x40 : 0, 2]),
      blocks(frame.data ?? lzw(Array<number>(w * h).fill(frame.color ?? 0))));
  }
  return Buffer.concat([...parts, Buffer.from([0x3b]), options.tail ?? Buffer.alloc(0)]);
}
export const animatedGif = () => gif({ frames: [{ color: 0 }, { color: 1 }] });
