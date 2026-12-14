import { setTimeout as wait } from 'node:timers/promises';
import { textEvents } from './contract.mjs';
import { createLocalAgentSession } from './local-session.mjs';
import { inside } from '../folders.mjs';

const uuidPattern = /^[\da-f-]{36}$/i;
const decisionWindow = 46_000;

// One permission per call: paths are checked here against the authorized folder before the server hears of it.
function folderRelay({ request, job, root, signal, store }) {
  const used = new Set();
  let queue = Promise.resolve();
  const ask = async ({ ref, kind, paths }) => {
    try {
      if (typeof ref !== 'string' || !/^[\w-]{1,80}$/.test(ref) || !['read', 'write'].includes(kind) ||
          !Array.isArray(paths) || !paths.length || paths.length > 64) return false;
      for (const path of paths) if (!(await inside(root, path))) return false;
      if (used.has(ref) || signal.aborted) return false;
      used.add(ref);
      if (!(await store.get(job.folder))) return false;
      const response = await request('approval', { id: job.id, ref, kind, scope: job.folder });
      if (response.status !== 201) return false;
      const { approval } = await response.json();
      const deadline = Date.now() + decisionWindow;
      while (!signal.aborted && Date.now() < deadline) {
        const result = await request('decision', { id: job.id, approval });
        if (result.status === 200) {
          if ((await result.json()).decision !== 'allow') return false;
          const state = await request('state', { id: job.id });
          return state.status === 200 && (await state.json()).state === 'running' && !signal.aborted &&
            Boolean(await store.get(job.folder));
        }
        if (result.status !== 204) return false;
        await wait(500, undefined, { signal });
      }
    } catch { /* an error is a refusal */ }
    return false;
  };
  return request_ => {
    const run = queue.then(() => ask(request_));
    queue = run;
    return run;
  };
}

export async function executeRemoteAgent({ request: submit, adapter, approve, model, connection, folders, sessions }) {
  const request = (path, data) => submit(path, connection ? { ...data, connection } : data);
  const next = await request('next', { model });
  if (next.status === 204) return 'idle';
  if (next.status !== 200) throw new Error('Consulta ao Bridge recusada.');
  const job = await next.json();
  if ((connection ? job.version !== 3 || job.connection !== connection || job.adapter !== adapter.id : job.version !== 2) || job.operation !== 'agent.text.generate' || job.model !== model ||
      typeof job.device !== 'string' || !/^[\da-f-]{36}$/i.test(job.id) || !Number.isFinite(job.expiresAt) ||
      typeof job.prompt !== 'string' || !job.prompt.trim() || Buffer.byteLength(job.prompt) > 4096) {
    throw new Error('Operação do Bridge inválida.');
  }
  // The server asks for resume only for a verified session.resume connection and a chat. Native ids never leave this computer.
  if (job.resume !== undefined && (job.resume !== '1' || !connection || typeof job.chat !== 'string' || !uuidPattern.test(job.chat))) {
    throw new Error('Operação do Bridge inválida.');
  }
  const abilities = connection ? await adapter.capabilities?.() ?? [] : [];
  const nativeResume = job.resume === '1' && sessions && abilities.includes('session.resume');
  const confirmStop = abilities.includes('cancel.confirm') && typeof adapter.stop === 'function';
  let accepted = 0;
  const event = async (action, extra = {}) => {
    const data = { id: job.id, action, ...extra };
    if (connection) data.sequence = String(accepted + 1);
    const result = await request('event', data);
    if (result.status === 204) accepted++;
    return result;
  };
  // An authorized folder is only used when it still exists locally and the adapter can relay approvals.
  const hasFolder = connection && job.folder !== undefined && job.folder !== '';
  if (hasFolder && (typeof job.folder !== 'string' || !uuidPattern.test(job.folder))) throw new Error('Operação do Bridge inválida.');
  const folder = hasFolder ? await folders?.get(job.folder).catch(() => undefined) : undefined;
  if (hasFolder && (!folder || !(await adapter.capabilities?.())?.includes('approval.relay'))) {
    return (await event('deny')).status === 204 ? 'denied' : 'unavailable';
  }
  if ((await approve(job)) !== true) {
    return (await event('deny')).status === 204 ? 'denied' : 'unavailable';
  }
  const local = createLocalAgentSession(connection ? {
    async *streamText(req) {
      // Only reviewed factories can opt in. A1 text adapters receive no relay.
      if (hasFolder) {
        const current = await folders.get(job.folder).catch(() => undefined);
        if (!current || current.path !== folder.path) throw new Error('Pasta indisponível.');
        req.workspace = { root: current.path };
        req.requestApproval = folderRelay({ request, job, root: current.path, signal: req.signal, store: folders });
      } else if ((await adapter.capabilities?.())?.includes('approval.relay')) {
        req.requestApproval = async ({ref,kind,scope}) => {
          req.signal.throwIfAborted();
          const response = await request('approval',{id:job.id,ref,kind,scope});
          if (response.status !== 201) throw new Error('Pedido recusado.');
          const {approval} = await response.json();
          while (!req.signal.aborted) {
            const result = await request('decision',{id:job.id,approval});
            if (result.status === 200) {
              const {decision} = await result.json();
              if (decision !== 'allow') return false;
              const state = await request('state',{id:job.id});
              return state.status === 200 && (await state.json()).state === 'running' && !req.signal.aborted;
            }
            if (result.status !== 204) throw new Error('Decisão indisponível.');
            await wait(500,undefined,{signal:req.signal});
          }
          return false;
        };
      }
      if (nativeResume) {
        const saved = await sessions.get(connection, job.chat, adapter.id).catch(() => undefined);
        req.native = { ...(saved ? { resume: saved } : {}),
          save: id => sessions.set(connection, job.chat, adapter.id, id), forget: () => sessions.forget(connection, job.chat) };
      }
      for await (const item of textEvents(adapter, req)) {
        if (item.type === 'text') yield { type:'text', text:item.delta };
      }
    }
  } : adapter, { ...job, approved: true });
  const scope = { id: job.id, operation: job.operation, model };
  const issued = await request('grant', scope);
  if (issued.status !== 200) return 'unavailable';
  const grant = await issued.json();
  if (!grant || typeof grant.token !== 'string' || !/^[\w-]{43}$/.test(grant.token) ||
      !Number.isFinite(grant.expiresAt) || grant.expiresAt > job.expiresAt || grant.expiresAt <= Date.now()) {
    return 'unavailable';
  }
  const stop = new AbortController();
  let reason;
  const check = async () => {
    const response = await request('state', { id: job.id });
    if (response.status !== 200) return 'unavailable';
    const { state } = await response.json();
    return state;
  };
  const acknowledgeCancellation = async action => {
    const ack = await event(action).catch(() => undefined);
    return ack?.status === 204 ? 'cancelled' : 'unavailable';
  };
  // Approval and dispatch are separate requests. Check for intervening revocation first.
  const initialState = await check().catch(() => 'unavailable');
  if (initialState !== 'running') {
    local.revoke();
    if (initialState === 'cancelling') return acknowledgeCancellation('cancelled_before_dispatch');
    return ['revoked', 'cancelled', 'expired', 'interrupted'].includes(initialState) ? initialState : 'unavailable';
  }
  if (Date.now() >= grant.expiresAt) return 'unavailable';
  const dispatch = await request('dispatch', { ...scope, token: grant.token });
  if (dispatch.status !== 204) {
    if (dispatch.status === 409 && await check().catch(() => 'unavailable') === 'cancelling') {
      return acknowledgeCancellation('cancelled_before_dispatch');
    }
    return 'unavailable';
  }
  // Dispatch consumes the grant. Authorization can change while its response is in transit.
  const finalState = await check().catch(() => 'unavailable');
  if (finalState !== 'running' || Date.now() >= grant.expiresAt) {
    local.revoke();
    if (finalState === 'cancelling') return acknowledgeCancellation('cancelled_before_provider');
    return 'unavailable';
  }
  let stopping, stopOutcome;
  const monitor = (async () => {
    try {
      while (!stop.signal.aborted) {
        await wait(250, undefined, { signal: stop.signal });
        if (hasFolder && !(await folders.get(job.folder).catch(() => undefined))) {
          reason = 'folder-removed';
          local.revoke();
          return;
        }
        const state = await check();
        if (state !== 'running') {
          reason = state;
          // Ask the tool to stop and wait for its own proof before the transport is cut. Never blocks other states.
          if (state === 'cancelling' && confirmStop && started) {
            stopping = (async () => {
              const outcome = await Promise.resolve().then(() => adapter.stop()).catch(() => 'unknown');
              stopOutcome = outcome === 'confirmed' ? 'confirmed' : 'unknown';
              local.revoke();
              return stopOutcome;
            })();
            await stopping;
            return;
          }
          local.revoke();
          return;
        }
      }
    } catch {
      if (!stop.signal.aborted) {
        reason = 'unavailable';
        local.revoke();
      }
    }
  })();

  // A fresh model lookup may take longer than a monitor interval or outlive the grant.
  let started = false;
  const beforeSend = async () => {
    if (await check() !== 'running' || reason || Date.now() >= grant.expiresAt) {
      throw new Error('Autorização indisponível após verificar o modelo.');
    }
    started = true;
  };
  let sequence = 2;
  try {
    for await (const item of local.run({ beforeSend })) {
      started = true;
      if (item.type !== 'text') continue;
      for (const chunk of connection ? [item.text] : item.text.match(/[\s\S]{1,900}/gu) ?? []) {
        if (reason || (await event('text', { sequence: String(++sequence), text: chunk })).status !== 204) {
          throw new Error('O servidor recusou o evento.');
        }
      }
    }
    if (!reason && (await event('completed')).status === 204) return 'completed';
    throw new Error('Conclusão recusada.');
  } catch (error) {
    // The monitor may be waiting for the tool's confirmation. Its outcome decides the acknowledgement.
    if (stopping) await stopping.catch(() => {});
    const aborted = reason === 'cancelling' && (error?.name === 'AbortError' || stopOutcome === 'unknown');
    const state = await check().catch(() => reason);
    if (state === 'cancelling') {
      if (!started) return acknowledgeCancellation('cancelled_before_provider');
      if (stopOutcome === 'confirmed') {
        const ack = await event('cancelled_confirmed').catch(() => undefined);
        if (ack?.status === 204) return 'cancelled';
        // The server does not accept the proof for this connection: fall back to the transport-level record.
      }
      // A rejected completion or output event alone does not prove a transport abort.
      return acknowledgeCancellation(aborted ? 'cancelled' : 'cancelled_unconfirmed');
    }
    if (state === 'running') await event('failed').catch(() => {});
    return state === 'running' ? 'failed' : (state ?? 'unavailable');
  } finally {
    local.cancel();
    stop.abort();
    await monitor;
  }
}
