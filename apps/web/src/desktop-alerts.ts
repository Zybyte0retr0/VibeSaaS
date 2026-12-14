// A4 6/8 · Native desktop alerts. The renderer only reports an opaque notice id; the main
// process decides and builds the fixed text locally. Nothing private crosses this boundary.
const notice = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const desktopAlertText = 'Há um novo aviso das IAs';

export type Trusted = { id: number; origin: string };
export type AlertRequest = { sender: number; mainFrame: boolean; url: string; id: unknown };

export function createDesktopAlerts(options: {
  trusted: () => Trusted | undefined;
  show: (id: string) => boolean;
  now?: () => number;
  perMinute?: number;
}) {
  const now = options.now ?? Date.now;
  const limit = options.perMinute ?? 6;
  const seen = new Set<string>();
  const recent: number[] = [];
  let closed = false;
  return {
    handle(request: AlertRequest) {
      if (closed) return false;
      const trusted = options.trusted();
      if (!trusted || request.sender !== trusted.id || !request.mainFrame) return false;
      let origin: string;
      try { origin = new URL(request.url).origin; } catch { return false; }
      if (origin !== trusted.origin || typeof request.id !== 'string' || !notice.test(request.id)) return false;
      const id = request.id.toLowerCase();
      if (seen.has(id)) return false;
      const time = now();
      while (recent.length && recent[0] <= time - 60_000) recent.shift();
      if (recent.length >= limit) return false;
      if (!options.show(id)) return false;
      seen.add(id);
      if (seen.size > 500) seen.delete(seen.values().next().value!);
      recent.push(time);
      return true;
    },
    close() { closed = true; seen.clear(); recent.length = 0; }
  };
}
