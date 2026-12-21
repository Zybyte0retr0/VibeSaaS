export const softwareFlag: string;
export function gpuMode(env: Record<string, string | undefined>): 'auto' | 'software' | 'hardware';
export function useSoftware(input: { env: Record<string, string | undefined>; argv: readonly string[]; marked?: boolean }): boolean;
export function gpuFailure(details: { type?: string; reason?: string } | undefined): boolean;
export function findOpener(env: Record<string, string | undefined>, exists?: (path: string) => boolean, executable?: (path: string) => boolean): string | undefined;
export function externalTarget(value: string): string | undefined;
