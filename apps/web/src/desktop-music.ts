// Música no desktop. Mesma barreira de origem das pastas: só a janela confiável, no quadro principal e na origem local.
// O renderer nunca passa comando, caminho nem link: serviço e ação vêm de listas fechadas.
import type { Trusted } from './desktop-folders.ts';

export type MusicRequest = {
  sender: number; mainFrame: boolean; url: string; action: unknown; provider?: unknown; control?: unknown;
};
export type MusicCall =
  | { action: 'providers' }
  | { action: 'status' | 'open'; provider: 'spotify' | 'apple-music' }
  | { action: 'control'; provider: 'spotify' | 'apple-music'; control: (typeof controls)[number] };

const providers = ['spotify', 'apple-music'] as const;
const controls = ['playpause', 'next', 'previous', 'volumeUp', 'volumeDown', 'rateUp', 'rateDown'] as const;
const pick = <T extends string>(list: readonly T[], value: unknown): T | undefined =>
  list.find(item => item === value);

export function createDesktopMusic(options: { trusted: () => Trusted | undefined; now?: () => number; perMinute?: number }) {
  const now = options.now ?? Date.now;
  const limit = options.perMinute ?? 60;
  const recent: number[] = [];
  let closed = false;
  return {
    authorize(request: MusicRequest): MusicCall | undefined {
      if (closed) return undefined;
      const trusted = options.trusted();
      if (!trusted || request.sender !== trusted.id || !request.mainFrame) return undefined;
      let origin: string;
      try { origin = new URL(request.url).origin; } catch { return undefined; }
      if (origin !== trusted.origin) return undefined;
      const provider = pick(providers, request.provider);
      let call: MusicCall | undefined;
      if (request.action === 'providers') call = { action: 'providers' };
      else if ((request.action === 'status' || request.action === 'open') && provider) call = { action: request.action, provider };
      else if (request.action === 'control' && provider) {
        const control = pick(controls, request.control);
        if (control) call = { action: 'control', provider, control };
      }
      if (!call) return undefined;
      const time = now();
      while (recent.length && recent[0] <= time - 60_000) recent.shift();
      if (recent.length >= limit) return undefined;
      recent.push(time);
      return call;
    },
    close() { closed = true; recent.length = 0; }
  };
}
