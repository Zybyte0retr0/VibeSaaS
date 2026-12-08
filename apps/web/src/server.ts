import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createSession, getViewer, hashPassword, hashToken, verifyPassword } from './auth.ts';
import type { Database } from './database.ts';
import { authPage, workspacePage, type Channel, type Message } from './views.ts';

const stylesheet = new URL('../../../../apps/web/public/style.css', import.meta.url);
const devStylesheet = new URL('../public/style.css', import.meta.url);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function redirect(res: ServerResponse, location: string) {
  res.writeHead(303, { Location: location }).end();
}

function html(res: ServerResponse, content: string, status = 200) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(content);
}

function sessionCookie(value: string, maxAge: number, secure: boolean) {
  return `tb_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

async function form(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, 'Formato de formulário inválido.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32_768) throw new HttpError(413, 'Formulário muito grande.');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function isUniqueViolation(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

export function createTalkByteServer(db: Database, publicOrigin?: string) {
  const attempts = new Map<string, { count: number; until: number }>();
  function limitAuth(ip: string) {
    const now = Date.now();
    for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
    const entry = attempts.get(ip) ?? { count: 0, until: now + 60_000 };
    if (entry.count >= 15) throw new HttpError(429, 'Aguarde um minuto e tente novamente.');
    entry.count++;
    attempts.set(ip, entry);
  }

  const dummyPassword = hashPassword('dummy-password-for-timing');
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const origin = publicOrigin ?? `http://${req.headers.host}`;
      const url = new URL(req.url ?? '/', origin);
      const path = url.pathname;
      const method = req.method;
      const secure = origin.startsWith('https://');
      if (method === 'POST' && req.headers.origin !== origin) {
        throw new HttpError(403, 'Origem do formulário inválida.');
      }
      if (method === 'GET' && path === '/style.css') {
        const css = await readFile(import.meta.url.endsWith('.ts') ? devStylesheet : stylesheet);
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(css);
        return;
      }
      if (method === 'GET' && path === '/health') {
        await db.query('SELECT 1');
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
        return;
      }

      const token = req.headers.cookie?.match(/(?:^|;\s*)tb_session=([\w-]{43})(?:;|$)/)?.[1] ?? '';
      const viewer = await getViewer(db, token);
      if (path === '/login' || path === '/register') {
        const mode = path === '/login' ? 'login' : 'register';
        if (viewer) return redirect(res, '/');
        if (method === 'GET') return html(res, authPage(mode));
        if (method === 'POST') {
          limitAuth(req.socket.remoteAddress ?? 'unknown');
          const fields = await form(req);
          const email = (fields.get('email') ?? '').trim().toLowerCase();
          const password = fields.get('password') ?? '';
          const name = (fields.get('name') ?? '').trim();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
              !password || password.length > 128 ||
              (mode === 'register' && (!name || name.length > 60 || password.length < 12))) {
            return html(res, authPage(mode, 'Confira os dados do formulário.'), 400);
          }
          let accountId: string;
          if (mode === 'register') {
            const passwordHash = await hashPassword(password);
            try {
              accountId = await db.transaction(async tx => {
                const account = await tx.query<{ id: string }>(
                  'INSERT INTO account (email, name, password) VALUES ($1, $2, $3) RETURNING id',
                  [email, name, passwordHash]
                );
                const id = account.rows[0].id;
                const workspace = await tx.query<{ id: string }>(
                  'INSERT INTO workspace (owner_id, name) VALUES ($1, $2) RETURNING id',
                  [id, `Workspace de ${name}`]
                );
                await tx.query("INSERT INTO channel (workspace_id, name) VALUES ($1, 'geral')", [workspace.rows[0].id]);
                return id;
              });
            } catch (error) {
              if (!isUniqueViolation(error)) throw error;
              return html(res, authPage(mode, 'Não foi possível criar a conta com esses dados.'), 409);
            }
          } else {
            const { rows: [account] } = await db.query<{ id: string; password: string }>(
              'SELECT id, password FROM account WHERE email = $1', [email]
            );
            const matches = await verifyPassword(password, account?.password ?? await dummyPassword);
            if (!account || !matches) return html(res, authPage(mode, 'E-mail ou senha inválidos.'), 401);
            accountId = account.id;
          }
          const newToken = await createSession(db, accountId);
          res.setHeader('Set-Cookie', sessionCookie(newToken, 86_400, secure));
          return redirect(res, '/');
        }
      }
      if (!viewer) {
        if (method === 'GET' && path === '/') return redirect(res, '/login');
        throw new HttpError(401, 'Entre para continuar.');
      }
      if (method === 'POST' && path === '/logout') {
        await db.query('DELETE FROM session WHERE token_hash = $1', [hashToken(token)]);
        res.setHeader('Set-Cookie', sessionCookie('', 0, secure));
        return redirect(res, '/login');
      }

      async function renderWorkspace(selected: string | null, error = '', status = 200) {
        const { rows: channels } = await db.query<Channel>(
          "SELECT id, name FROM channel WHERE workspace_id = $1 ORDER BY (name = 'geral') DESC, name",
          [viewer!.workspace_id]
        );
        const active = selected ? channels.find(channel => channel.id === selected) : channels[0];
        if (!active) throw new HttpError(404, 'Canal indisponível.');
        const { rows: messages } = await db.query<Message>(`
          SELECT account.name AS author, recent.body, recent.created_at
          FROM (SELECT * FROM message WHERE channel_id = $1 ORDER BY id DESC LIMIT 100) AS recent
          JOIN account ON account.id = recent.author_id ORDER BY recent.id
        `, [active.id]);
        html(res, workspacePage(viewer!, channels, active, messages, error), status);
      }

      if (method === 'GET' && path === '/') return await renderWorkspace(url.searchParams.get('channel'));
      if (method === 'POST' && path === '/channels') {
        const name = ((await form(req)).get('name') ?? '').trim().toLowerCase();
        if (!/^[\p{L}\p{N}][\p{L}\p{N}-]{0,39}$/u.test(name)) {
          return await renderWorkspace(null, 'Use até 40 letras, números ou hífens.', 400);
        }
        try {
          const { rows: [channel] } = await db.query<Channel>(
            'INSERT INTO channel (workspace_id, name) VALUES ($1, $2) RETURNING id', [viewer.workspace_id, name]
          );
          return redirect(res, `/?channel=${channel.id}`);
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          return await renderWorkspace(null, 'Já existe um canal com esse nome.', 409);
        }
      }
      if (method === 'POST' && path === '/messages') {
        const fields = await form(req);
        const channel = fields.get('channel') ?? '';
        const body = (fields.get('body') ?? '').trim();
        if (!uuid.test(channel)) throw new HttpError(404, 'Canal indisponível.');
        if (!body || body.length > 2000 || body.includes('\0')) {
          return await renderWorkspace(channel, 'Digite uma mensagem com até 2.000 caracteres.', 400);
        }
        const result = await db.query(`
          INSERT INTO message (channel_id, author_id, body)
          SELECT id, $3, $4 FROM channel WHERE id = $1 AND workspace_id = $2
        `, [channel, viewer.workspace_id, viewer.id, body]);
        if (!result.affectedRows) throw new HttpError(404, 'Canal indisponível.');
        return redirect(res, `/?channel=${channel}#composer`);
      }
      throw new HttpError(404, 'Página não encontrada.');
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error('Falha interna ao processar requisição.');
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(error instanceof HttpError ? error.message : 'Erro interno.');
    }
  });
}
