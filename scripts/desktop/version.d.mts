export type ReleaseInfo = { version: string; base: string; preview: string; tag: string; debVersion: string; title: string };
export function releaseInfo(version: string): ReleaseInfo;
export const release: ReleaseInfo;
export function nsisDefines(info: ReleaseInfo): string;
