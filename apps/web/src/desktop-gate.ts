import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const desktopCookieName = 'tb_desktop';
export const desktopEnterPath = '/__desktop/enter';

function same(a: string | undefined, b: string) {
  return typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function cookieValue(header: string | undefined, name: string) {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/**
 * Porta do servidor desktop. Modo padrão (Electron): só o cabeçalho X-TalkByte-Desktop, injetado pelo processo principal.
 * Modo cookie (Tauri/WebKitGTK, que não injeta cabeçalhos em cada requisição): além do cabeçalho, aceita o cookie
 * HttpOnly SameSite=Strict que a rota /__desktop/enter grava ao receber a chave efêmera. O Host continua exigido.
 * Devolve true quando a resposta já foi enviada (403 ou troca por cookie).
 */
export function desktopGate(key: string, cookieMode: boolean) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const hostOk = req.headers.host === `127.0.0.1:${req.socket.localPort}`;
    if (cookieMode && hostOk && req.method === 'GET') {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === desktopEnterPath) {
        if (!same(url.searchParams.get('k') ?? undefined, key)) {
          res.writeHead(403).end();
        } else {
          // 200 (não 303): o app só abre a raiz depois que esta página termina, quando o cookie já está gravado.
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': `${desktopCookieName}=${key}; Path=/; HttpOnly; SameSite=Strict` })
            .end('<!doctype html><meta charset="utf-8"><title>TalkByte</title>');
        }
        return true;
      }
    }
    const allowed = hostOk && (same(req.headers['x-talkbyte-desktop'] as string | undefined, key) ||
      (cookieMode && same(cookieValue(req.headers.cookie, desktopCookieName), key)));
    if (allowed) return false;
    res.writeHead(403).end();
    return true;
  };
}
