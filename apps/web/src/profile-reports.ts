import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { getDevProfile } from './devprofile.ts';
import { PostError, isModerator, reportReasons } from './posts.ts';
import { requireActiveFactor } from './privileged.ts';

// Denúncia de perfil de dev (migração 1034). Só lê e grava profile_report, dev_profile, account, post_action e
// account_feed_suspension (mesma moderação do Feed). Nada de workspace ou comunidade.
// Ordem de travas: sessão → taxa (advisory, por conta) → [suspensão (advisory), só ao suspender] → linha da denúncia → perfil.

export const profileDecisions = ['dismiss', 'clear', 'suspend'] as const;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const conflict = Symbol('conflict');
export const maxOpenProfileReports = 30;

async function run<T>(db: Database, operation: (tx: Queryable) => Promise<T>): Promise<T> {
  const result = await db.transaction(operation).catch(denyConflict<typeof conflict>(conflict));
  if (result === conflict) throw new PostError(409, 'O acesso mudou durante a operação. Tente novamente.');
  return result;
}
async function session(tx: Queryable, account: string, token: string) {
  if (!await lockSession(tx, account, hashToken(token))) throw new PostError(403, 'Sessão inválida.');
}

export async function reportProfile(db: Database, reporter: string, token: string, username: string, reason: string) {
  if (!Object.hasOwn(reportReasons, reason)) throw new PostError(400, 'Motivo inválido.');
  return run(db, async tx => {
    await session(tx, reporter, token);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.profile.report'), hashtext($1))", [reporter]);
    // Mesma visibilidade do perfil público: inexistente, não encontrável, bloqueado e suspenso dão 404.
    const target = await getDevProfile(tx, reporter, username);
    if (!target) throw new PostError(404, 'Perfil indisponível.');
    if (target.is_self) throw new PostError(400, 'Você não pode denunciar o próprio perfil.');
    const { rows: [open] } = await tx.query<{ total: number }>("SELECT count(*)::int AS total FROM profile_report WHERE reporter_id=$1 AND state='open'", [reporter]);
    if (Number(open.total) >= maxOpenProfileReports) throw new PostError(429, 'Muitas denúncias em análise. Aguarde a moderação.');
    // Repetir a denúncia aberta é idempotente e não revela nada.
    await tx.query(`INSERT INTO profile_report (reporter_id, target_id, reason, headline_seen, bio_seen) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (reporter_id, target_id) WHERE state='open' DO NOTHING`, [reporter, target.account_id, reason, target.headline, target.bio]);
    return true;
  });
}

export type ProfileReportItem = {
  id: string; reason: keyof typeof reportReasons; target_id: string; target: string; username: string; headline_seen: string; bio_seen: string; created_at: Date;
};

// Só moderação. Nunca inclui quem denunciou, nem casos contra o próprio moderador.
export async function profileQueue(db: Queryable, viewer: string, token: string) {
  if (!isModerator(viewer)) return;
  await requireActiveFactor(db, viewer, 'moderator', token);
  const { rows } = await db.query<ProfileReportItem & { id: string }>(`
    SELECT r.id, r.reason, r.target_id, a.name AS target, a.username, r.headline_seen, r.bio_seen, r.created_at
    FROM profile_report r JOIN account a ON a.id=r.target_id
    WHERE r.state='open' AND r.target_id<>$1 ORDER BY r.created_at, r.id LIMIT 100`, [viewer]);
  return rows;
}

export async function decideProfileReport(db: Database, actor: string, token: string, report: string, decision: string, hours: number) {
  if (!isModerator(actor)) throw new PostError(403, 'Apenas a moderação decide denúncias.');
  if (!(profileDecisions as readonly string[]).includes(decision) || !idPattern.test(report) ||
      (decision === 'suspend' && !(Number.isInteger(hours) && hours >= 1 && hours <= 8760))) {
    throw new PostError(400, 'Decisão inválida.');
  }
  return run(db, async tx => {
    await session(tx, actor, token);
    await requireActiveFactor(tx, actor, 'moderator', token);
    const { rows: [row] } = await tx.query<{ target_id: string }>(
      "SELECT target_id FROM profile_report WHERE id=$1 AND state='open' AND target_id<>$2 FOR UPDATE", [report, actor]).catch(accessLockError);
    if (!row) throw new PostError(409, 'Denúncia inexistente ou já decidida.');
    if (decision === 'suspend' && isModerator(row.target_id)) throw new PostError(403, 'Contas de moderação não são suspensas aqui.');
    // Mesma chave do Feed: suspensões da mesma conta se serializam.
    if (decision === 'suspend') await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.suspension'), hashtext($1))", [row.target_id]);
    let noticeId = '';
    if (decision === 'dismiss') {
      await tx.query("UPDATE profile_report SET state='dismissed', decision='dismiss', handled_by=$2, decided_at=clock_timestamp() WHERE id=$1", [report, actor]);
    } else {
      // Aviso à pessoa (sem quem denunciou): motivo da denúncia mais antiga e cópia do texto que está saindo.
      const { rows: [first] } = await tx.query<{ reason: string }>(
        "SELECT reason FROM profile_report WHERE target_id=$1 AND state='open' ORDER BY created_at, id LIMIT 1", [row.target_id]);
      const { rows: [before] } = await tx.query<{ headline: string; bio: string; languages: string[] }>(
        'SELECT headline, bio, languages FROM dev_profile WHERE account_id=$1', [row.target_id]);
      noticeId = (await tx.query<{ id: string }>(`INSERT INTO profile_notice (target_id, decision, reason, headline_before, bio_before, languages_before)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [row.target_id, decision, first.reason, before?.headline ?? '', before?.bio ?? '', before?.languages ?? []])).rows[0].id;
      await tx.query(`UPDATE dev_profile SET headline='', bio='', languages='{}', updated_at=now() WHERE account_id=$1`, [row.target_id]);
      // A foto sai junto e não volta com um recurso aceito (os bytes são apagados).
      await tx.query('DELETE FROM account_photo WHERE account_id=$1', [row.target_id]);
      await tx.query(`UPDATE profile_report SET state='actioned', decision=$3, handled_by=$2, decided_at=clock_timestamp()
        WHERE target_id=$1 AND state='open'`, [row.target_id, actor, decision]);
    }
    if (decision === 'suspend') {
      await tx.query(`INSERT INTO account_feed_suspension (account_id, until, reason, created_by)
        VALUES ($1, clock_timestamp() + make_interval(hours => $2::int), 'denúncia de perfil', $3)
        ON CONFLICT (account_id) DO UPDATE SET until=EXCLUDED.until, reason=EXCLUDED.reason, created_by=EXCLUDED.created_by, created_at=now()
        `, [row.target_id, hours, actor]);
      // Copia o valor na própria consulta: o PostgreSQL guarda microssegundos e um Date do JavaScript só tem milissegundos.
      await tx.query('UPDATE profile_notice SET suspended_until=(SELECT until FROM account_feed_suspension WHERE account_id=$2) WHERE id=$1', [noticeId, row.target_id]);
    }
    await tx.query('INSERT INTO post_action (actor_id, target_id, post_id, action, detail) VALUES ($1,$2,NULL,$3,$4)',
      [actor, row.target_id, `profile-${decision}`, decision === 'suspend' ? `${hours} h` : '']);
    return true;
  });
}
