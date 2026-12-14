import { currentStream } from './workspace-events.ts';
import type { ServerResponse } from 'node:http';
import type { Database } from './database.ts';
import { readRemoteEvents } from './remote-sessions.ts';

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
  let timer: NodeJS.Timeout;
  const send = (rows: Awaited<ReturnType<typeof read>>) => {
    if (res.destroyed || res.writableEnded) return;
    if (!rows.length) {
      res.end('event: closed\ndata: {}\n\n');
      return;
    }
    for (const event of rows) {
      if (event.sequence === null) continue;
      cursor = event.sequence;
      if (!res.write(`id: ${cursor}\nevent: stage\ndata: ${JSON.stringify(event)}\n\n`)) {
        res.end();
        return;
      }
    }
    if (!['pending', 'running'].includes(rows[0].session_state)) {
      res.end('event: closed\ndata: {}\n\n');
      return;
    }
    timer = setTimeout(async () => {
      try { send(await read()); } catch { res.end(); }
    }, 1000);
  };
  res.once('close', () => clearTimeout(timer));
  send(initial);
  return true;
}
