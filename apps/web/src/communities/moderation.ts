import { accessLockError } from '../access-lock.ts';
import { hashToken } from '../auth.ts';
import type { Database, Queryable } from '../database.ts';
import { invalidate } from '../workspace-events.ts';
import { removeLocked } from './rooms.ts';
import { lockRoom, removeReplyLocked } from './threads.ts';
import { CommunityError, audit, auditBudget, lockMembers, outranks, retire, roleOf, run, session, unavailable } from './shared.ts';
import type { CommunityRole, MemberState } from './shared.ts';

export type ModerationAction = 'approve' | 'decline' | 'mute' | 'unmute' | 'expel' | 'remove' | 'unban' | 'promote' | 'demote';
export const moderationActions = ['approve', 'decline', 'mute', 'unmute', 'expel', 'remove', 'unban', 'promote', 'demote'] as const;

async function apply(tx: Queryable, community: string, actor: string, target: string, action: ModerationAction,
  options: { minutes?: number; version?: string }) {
  if (actor === target) throw new CommunityError(403, 'Ação indisponível para a própria conta.');
  const rows = await lockMembers(tx, community, [actor, target]);
  const me = roleOf(rows.get(actor));
  const subject = rows.get(target);
  if (!me || me === 'member' || !subject) throw unavailable();
  const subjectRole = subject.owner ? 'owner' : subject.state === 'active' ? subject.role : 'none';
  const ownerOnly = action === 'unban' || action === 'promote' || action === 'demote';
  if ((ownerOnly && me !== 'owner') || !outranks(me, subjectRole)) throw new CommunityError(403, 'Sem permissão para esta ação.');
  const expected: Record<ModerationAction, MemberState> = {
    approve: 'pending', decline: 'pending', unban: 'expelled', mute: 'active', unmute: 'active',
    expel: 'active', remove: 'active', promote: 'active', demote: 'active'
  };
  if (subject.state !== expected[action] && !(action === 'expel' && subject.state === 'pending')) {
    throw new CommunityError(409, 'A situação desta pessoa mudou.');
  }
  if ((action === 'approve' || action === 'decline') && options.version !== subject.access_version) {
    throw new CommunityError(409, 'Este pedido mudou. Recarregue a fila.');
  }
  if (action === 'promote' && subject.role !== 'member') throw new CommunityError(409, 'Já é moderador.');
  if (action === 'demote' && subject.role !== 'moderator') throw new CommunityError(409, 'Não é moderador.');
  let detail = '';
  const params = [community, target];
  switch (action) {
    case 'approve':
      await tx.query("UPDATE community_member SET state='active', joined_at=clock_timestamp(), access_version=gen_random_uuid() WHERE community_id=$1 AND account_id=$2", params);
      break;
    case 'decline':
      await tx.query("UPDATE community_member SET state='declined', access_version=gen_random_uuid() WHERE community_id=$1 AND account_id=$2", params);
      break;
    case 'mute': {
      const minutes = options.minutes ?? 0;
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) throw new CommunityError(400, 'Prazo inválido (1 minuto a 7 dias).');
      await tx.query("UPDATE community_member SET muted_until=clock_timestamp() + make_interval(mins => $3::int) WHERE community_id=$1 AND account_id=$2",
        [...params, minutes]);
      detail = `${minutes} min`;
      break;
    }
    case 'unmute':
      await tx.query('UPDATE community_member SET muted_until=NULL WHERE community_id=$1 AND account_id=$2', params);
      break;
    case 'expel':
      await tx.query("UPDATE community_member SET state='expelled', role='member', expelled_at=clock_timestamp() WHERE community_id=$1 AND account_id=$2", params);
      await retire(tx, community, target, subject.access_version);
      break;
    case 'remove':
      await tx.query("UPDATE community_member SET state='left', role='member' WHERE community_id=$1 AND account_id=$2", params);
      await retire(tx, community, target, subject.access_version);
      break;
    case 'unban':
      await tx.query("UPDATE community_member SET state='left', expelled_at=NULL WHERE community_id=$1 AND account_id=$2", params);
      break;
    case 'promote': case 'demote':
      await tx.query('UPDATE community_member SET role=$3 WHERE community_id=$1 AND account_id=$2',
        [...params, action === 'promote' ? 'moderator' : 'member']);
      await retire(tx, community, target, subject.access_version);
      break;
  }
  await audit(tx, community, actor, target, action, detail);
}

export async function moderate(db: Database, actor: string, token: string, community: string, target: string,
  action: ModerationAction, options: { minutes?: number; version?: string } = {}) {
  return run(db, async tx => {
    await session(tx, actor, token);
    await auditBudget(tx, actor);
    await apply(tx, community, actor, target, action, options);
    return true;
  });
}

export const reportReasons = { spam: 'Spam', abuse: 'Abuso', harassment: 'Assédio', illegal: 'Conteúdo ilegal', other: 'Outro' } as const;

export async function reportCommunity(db: Database, reporter: string, token: string, community: string,
  target: { message?: string; account?: string; reply?: string }, reason: string) {
  if (!Object.hasOwn(reportReasons, reason)) throw new CommunityError(400, 'Motivo inválido.');
  if (target.message !== undefined && !/^\d{1,18}$/.test(target.message)) throw unavailable();
  if (target.reply !== undefined && !/^\d{1,18}$/.test(target.reply)) throw unavailable();
  return run(db, async tx => {
    await session(tx, reporter, token);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.community.report'), hashtext($1))", [reporter]);
    const { rows: [recent] } = await tx.query<{ total: number }>(`SELECT count(*)::int AS total FROM community_report
      WHERE reporter_id=$1 AND created_at > clock_timestamp() - interval '1 hour'`, [reporter]);
    if (Number(recent.total) >= 20) throw new CommunityError(429, 'Muitas denúncias. Aguarde.', 3600);
    let subject = target.account;
    if (target.message) {
      const { rows: [message] } = await tx.query<{ author_id: string }>(`
        SELECT author_id FROM community_message WHERE id=$1 AND community_id=$2 AND removed_at IS NULL`, [target.message, community]);
      subject = message?.author_id;
    } else if (target.reply) {
      // Resposta de fio: a mesma fila, a mesma decisão. Resposta removida não é denunciável.
      const { rows: [found] } = await tx.query<{ author_id: string }>(`
        SELECT author_id FROM community_reply WHERE id=$1 AND community_id=$2 AND removed_at IS NULL`, [target.reply, community]);
      subject = found?.author_id;
    }
    if (!subject) throw unavailable();
    const rows = await lockMembers(tx, community, [reporter, subject]);
    if (!roleOf(rows.get(reporter)) || !rows.get(subject) || reporter === subject) throw unavailable();
    const { rows: inserted } = await tx.query(`
      INSERT INTO community_report (community_id, reporter_id, message_id, reply_id, target_id, reason)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (reporter_id, target_id, coalesce(message_id, 0), coalesce(reply_id, 0)) WHERE state='open' DO NOTHING RETURNING id`,
    [community, reporter, target.message ?? null, target.reply ?? null, subject, reason]);
    return inserted.length ? 'created' : 'duplicate';
  });
}

export type QueueReport = { id: string; reason: keyof typeof reportReasons; target: string; target_id: string; excerpt: string | null;
  message_id: string | null; reply_id: string | null; created_at: Date };

// The queue never carries the reporter. Cases against the viewer or against someone they cannot judge are hidden.
export async function moderationQueue(db: Queryable, actor: string, community: string) {
  const { rows: [me] } = await db.query<{ role: CommunityRole }>(`
    SELECT CASE WHEN c.owner_id=m.account_id THEN 'owner' ELSE m.role END AS role
    FROM community_member m JOIN community c ON c.id=m.community_id
    WHERE m.community_id=$1 AND m.account_id=$2 AND m.state='active'`, [community, actor]);
  if (!me || me.role === 'member') return;
  const [requests, reports, members, actions] = await Promise.all([
    db.query<{ account_id: string; name: string; access_version: string; joined_at: Date }>(`
      SELECT m.account_id, a.name, m.access_version, m.joined_at FROM community_member m JOIN account a ON a.id=m.account_id
      WHERE m.community_id=$1 AND m.state='pending' ORDER BY m.joined_at, m.account_id LIMIT 100`, [community]),
    db.query<QueueReport>(`
      SELECT r.id, r.reason, a.name AS target, r.target_id, coalesce(msg.body, rep.body) AS excerpt, r.message_id::text, r.reply_id::text, r.created_at
      FROM community_report r JOIN account a ON a.id=r.target_id
      JOIN community c ON c.id=r.community_id
      JOIN community_member t ON t.community_id=r.community_id AND t.account_id=r.target_id
      LEFT JOIN community_message msg ON msg.id=r.message_id
      LEFT JOIN community_reply rep ON rep.id=r.reply_id
      WHERE r.community_id=$1 AND r.state='open' AND r.target_id<>$2 AND c.owner_id<>r.target_id
        AND ($3='owner' OR NOT (t.state='active' AND t.role='moderator'))
      ORDER BY r.created_at, r.id LIMIT 100`, [community, actor, me.role]),
    db.query<{ account_id: string; name: string; role: CommunityRole; state: MemberState; muted_until: Date | null }>(`
      SELECT m.account_id, a.name, CASE WHEN c.owner_id=m.account_id THEN 'owner' ELSE m.role END AS role, m.state,
        CASE WHEN m.muted_until > now() THEN m.muted_until END AS muted_until
      FROM community_member m JOIN account a ON a.id=m.account_id JOIN community c ON c.id=m.community_id
      WHERE m.community_id=$1 AND m.state IN ('active', 'expelled') ORDER BY m.state, lower(a.name), m.account_id LIMIT 500`, [community]),
    db.query<{ action: string; detail: string; actor: string | null; target: string | null; created_at: Date }>(`
      SELECT h.action, h.detail, actor.name AS actor, target.name AS target, h.created_at FROM community_action h
      LEFT JOIN account actor ON actor.id=h.actor_id LEFT JOIN account target ON target.id=h.target_id
      WHERE h.community_id=$1 AND h.action NOT IN ('join', 'request', 'cancel', 'leave', 'create')
      ORDER BY h.id DESC LIMIT 50`, [community])
  ]);
  return { role: me.role, requests: requests.rows, reports: reports.rows, members: members.rows, actions: actions.rows };
}

export const reportDecisions = ['dismiss', 'delete-message', 'mute', 'expel'] as const;
export type ReportDecision = typeof reportDecisions[number];

export async function decideReport(db: Database, actor: string, token: string, community: string, report: string,
  decision: ReportDecision, minutes?: number) {
  return run(db, async tx => {
    await session(tx, actor, token);
    await auditBudget(tx, actor);
    const { rows: [found] } = await tx.query<{ target_id: string; message_id: string | null; reply_id: string | null }>(`
      SELECT target_id, message_id::text, reply_id::text FROM community_report WHERE id=$1 AND community_id=$2 AND state='open' FOR UPDATE`,
    [report, community]).catch(accessLockError);
    if (!found) throw new CommunityError(409, 'Esta denúncia já foi decidida.');
    if (found.target_id === actor) throw new CommunityError(403, 'Ninguém decide o próprio caso.');
    if (decision === 'dismiss' || decision === 'delete-message') {
      const rows = await lockMembers(tx, community, [actor, found.target_id]);
      const me = roleOf(rows.get(actor));
      const subject = rows.get(found.target_id);
      const subjectRole = subject?.owner ? 'owner' : subject?.state === 'active' ? subject.role : 'none';
      if (!me || me === 'member' || !outranks(me, subjectRole)) throw new CommunityError(403, 'Sem permissão para decidir.');
      if (decision === 'delete-message') {
        if (found.reply_id) {
          // Mesma ordem de travas de removeReply: sessão, taxa, associações (acima), sala, linha da resposta.
          const { rows: [home] } = await tx.query<{ room_id: string }>('SELECT room_id::text FROM community_reply WHERE id=$1 AND community_id=$2', [found.reply_id, community]);
          if (!home) throw new CommunityError(409, 'A resposta já foi removida.');
          await lockRoom(tx, community, home.room_id);
          const { rows: [live] } = await tx.query('SELECT id FROM community_reply WHERE id=$1 AND community_id=$2 AND removed_at IS NULL FOR UPDATE',
            [found.reply_id, community]).catch(accessLockError);
          if (live) await removeReplyLocked(tx, community, actor, hashToken(token), found.reply_id, found.target_id, home.room_id);
        } else {
          if (!found.message_id) throw new CommunityError(400, 'A denúncia não aponta uma mensagem.');
          await removeLocked(tx, community, actor, found.message_id, found.target_id);
        }
      } else {
        await audit(tx, community, actor, found.target_id, 'dismiss');
      }
    } else {
      await apply(tx, community, actor, found.target_id, decision, { minutes });
    }
    await tx.query(`UPDATE community_report SET state=$2, handled_by=$3, decision=$4, decided_at=clock_timestamp() WHERE id=$1`,
      [report, decision === 'dismiss' ? 'dismissed' : 'actioned', actor, decision]);
    return true;
  });
}

export async function myReports(db: Queryable, account: string, community: string) {
  const { rows } = await db.query<{ reason: keyof typeof reportReasons; state: string; created_at: Date }>(`
    SELECT reason, state, created_at FROM community_report WHERE reporter_id=$1 AND community_id=$2
    ORDER BY created_at DESC LIMIT 20`, [account, community]);
  return rows;
}


// Reabre, já filtrados, os fluxos de comunidade abertos por quem bloqueou (também usado pelo bloqueio feito no Feed).
export async function retireBlockerStreams(tx: Queryable, account: string) {
  const { rows } = await tx.query<{ previous: string }>(`
    UPDATE community_member m SET access_version=gen_random_uuid()
    FROM community_member old WHERE old.community_id=m.community_id AND old.account_id=m.account_id
      AND m.account_id=$1 AND m.state='active'
    RETURNING old.access_version AS previous`, [account]);
  for (const row of rows) await invalidate(tx, row.previous);
}

// Personal and unilateral: only the blocker's view changes. Their open streams are retired so tabs reload filtered.
export async function setBlock(db: Database, account: string, token: string, target: string, blocked: boolean) {
  return run(db, async tx => {
    await session(tx, account, token);
    if (target === account) throw new CommunityError(400, 'Não é possível bloquear a própria conta.');
    if (blocked) {
      const { rows: [shared] } = await tx.query(`
        SELECT 1 FROM community_member mine JOIN community_member theirs ON theirs.community_id=mine.community_id
        WHERE mine.account_id=$1 AND mine.state='active' AND theirs.account_id=$2 AND theirs.state='active' LIMIT 1`, [account, target]);
      if (!shared) throw new CommunityError(404, 'Pessoa indisponível.');
      await tx.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [account, target]);
    } else {
      await tx.query('DELETE FROM account_block WHERE blocker_id=$1 AND blocked_id=$2', [account, target]);
    }
    await retireBlockerStreams(tx, account);
    return true;
  });
}
