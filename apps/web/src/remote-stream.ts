import { currentStream } from './workspace-events.ts';
import type { ServerResponse } from 'node:http';
import type { Database } from './database.ts';
import { readRemoteEvents } from './remote-sessions.ts';
import { hashToken } from './auth.ts';
import { liveHub } from './live-hub.ts';

export async function streamRemoteSession(
  db: Database, res: ServerResponse, token: string, workspace: string, id: string, cursor: number
) {
  const read = async () => {
    const events = await readRemoteEvents(db, token, workspace, id, cursor);
    return await currentStream(res) ? events : [];
  };
  const initial = await read();
  if (!initial.length) return false;
  if (res.destroyed) return true;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 2000\n\n');
  for (const event of initial) {
    if (event.sequence === null) continue;
    cursor = event.sequence;
    if (!res.write(`id: ${cursor}\nevent: stage\ndata: ${JSON.stringify(event)}\n\n`)) { res.end(); return true; }
  }
  if (!['pending', 'running'].includes(initial[0].session_state)) {
    res.end('event: closed\ndata: {}\n\n');
    return true;
  }
  // As leituras seguintes ficam com o agendador central (LiveHub).
  liveHub(db).add({ kind: 'remote', res, tokenHash: hashToken(token), workspace, job: id, cursor, validatedAt: Date.now() });
  return true;
}
