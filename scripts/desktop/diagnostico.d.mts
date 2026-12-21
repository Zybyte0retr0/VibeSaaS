export interface Item { status: 'PASSOU' | 'AVISO' | 'FALHOU'; name: string; detail: string; fix?: string }
export const families: { name: string; libs: string[]; arch: string; debian: string }[];
export function parseLdd(output: string): { found: string[]; missing: string[] };
export function classifyLibraries(parsed: { found: string[]; missing: string[] }): { family: { name: string }; absent: string[]; present: string[]; ok: boolean }[];
export function maxGlibcRequired(file: string): string | undefined;
export function detectDisplay(env: Record<string, string | undefined>, exists?: (path: string) => boolean, uid?: number):
  { x11: boolean; wayland: boolean; requested: string; chosen?: string };
export function runChecks(options?: { env?: Record<string, string | undefined>; binary?: string; sandbox?: string }): Promise<Item[]>;
export function format(items: Item[]): { text: string; failed: number };
export function locate(argv: string[], execPath: string): { binary?: string; sandbox?: string };
export function main(argv?: string[], env?: Record<string, string | undefined>): Promise<number>;
export const runtimeLibraries: { soname: string; fatal: boolean; arch: string; debian: string; why: string }[];
export function libraryDirs(env: Record<string, string | undefined>, readText?: (path: string) => string): string[];
export function hasLibrary(soname: string, dirs: string[], exists?: (path: string) => boolean): boolean;
