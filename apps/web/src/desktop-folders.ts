// Part 1A · Authorized folders. Only the trusted window on the local origin may ask; the
// renderer never receives an absolute path, only opaque ids and short labels.
export type Trusted = { id: number; origin: string };
export type FolderRequest = { sender: number; mainFrame: boolean; url: string; action: unknown; id: unknown };
export type FolderCall =
  | { action: 'list' } | { action: 'pick' } | { action: 'remove'; id: string };

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function createDesktopFolders(options: {
  trusted: () => Trusted | undefined;
  now?: () => number;
  perMinute?: number;
}) {
  const now = options.now ?? Date.now;
  const limit = options.perMinute ?? 10;
  const recent: number[] = [];
  let closed = false;
  return {
    authorize(request: FolderRequest): FolderCall | undefined {
      if (closed) return undefined;
      const trusted = options.trusted();
      if (!trusted || request.sender !== trusted.id || !request.mainFrame) return undefined;
      let origin: string;
      try { origin = new URL(request.url).origin; } catch { return undefined; }
      if (origin !== trusted.origin) return undefined;
      let call: FolderCall;
      if (request.action === 'list' || request.action === 'pick') call = { action: request.action };
      else if (request.action === 'remove' && typeof request.id === 'string' && uuid.test(request.id)) {
        call = { action: 'remove', id: request.id.toLowerCase() };
      } else return undefined;
      const time = now();
      while (recent.length && recent[0] <= time - 60_000) recent.shift();
      if (recent.length >= limit) return undefined;
      recent.push(time);
      return call;
    },
    close() { closed = true; recent.length = 0; }
  };
}
