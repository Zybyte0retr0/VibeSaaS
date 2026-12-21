import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { cleanMessage } from './message-text.ts';
import { PostError, isModerator, reportReasons } from './posts.ts';
import { requireActiveFactor } from './privileged.ts';

// Aviso e recurso de perfil de dev (migração 1035). Só lê e grava profile_notice, dev_profile, account_feed_suspension e post_action.
// Ordem de travas: sessão → taxa (advisory, por conta) → linha do aviso → [suspensão (advisory)] → perfil.
export const appealDecisions = ['uphold', 'accept'] as const;
export const appealDays = 14;
export const maxAppealText = 500;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const conflict = Symbol('conflict');

async function run<T>(db: Database, operation: (tx: Queryable) => Promise<T>): Promise<T> {
  const result = await db.transaction(operation).catch(denyConflict<typeof conflict>(conflict));
  if (result === conflict) throw new PostError(409, 'O acesso mudou durante a operação. Tente novamente.');
  return result;
}

export type ProfileNotice = {
  id: string; decision: 'clear' | 'suspend'; reason: keyof typeof reportReasons; suspended_until: Date | null;
  headline_before: string; bio_before: string; created_at: Date; appeal_state: 'none' | 'open' | 'upheld' | 'accepted';
  appeal_text: string; can_appeal: boolean;
};

// Só a própria pessoa. Nunca inclui quem denunciou.
export async function listNotices(db: Queryable, account: string) {
  const { rows } = await db.query<ProfileNotice>(`
    SELECT id, decision, reason, suspended_until, headline_before, bio_before, created_at, appeal_state, appeal_text,
      (appeal_state = 'none' AND created_at > clock_timestamp() - make_interval(days => $2::int)) AS can_appeal
    FROM profile_notice WHERE target_id=$1 ORDER BY created_at DESC, id LIMIT 10`, [account, appealDays]);
  return rows;
}

export async function appealNotice(db: Database, account: string, token: string, notice: string, raw: string) {
  const text = cleanMessage(raw);
  if (!idPattern.test(notice)) throw new PostError(404, 'Aviso não encontrado.');
  if (text.length < 10 || text.length > maxAppealText || text.includes('\0')) {
    throw new PostError(400, `Explique em 10 a ${maxAppealText} caracteres.`);
  }
  return run(db, async tx => {
    if (!await lockSession(tx, account, hashToken(token))) throw new PostError(403, 'Sessão inválida.');
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.profile.appeal'), hashtext($1))", [account]);
    const { rows: [row] } = await tx.query<{ appeal_state: string; fresh: boolean }>(`
      SELECT appeal_state, created_at > clock_timestamp() - make_interval(days => $3::int) AS fresh
      FROM profile_notice WHERE id=$1 AND target_id=$2 FOR UPDATE`, [notice, account, appealDays]).catch(accessLockError);
    if (!row) throw new PostError(404, 'Aviso não encontrado.');
    if (row.appeal_state !== 'none') throw new PostError(409, 'Este aviso já tem um recurso.');
    if (!row.fresh) throw new PostError(409, `O prazo de ${appealDays} dias para recorrer terminou.`);
    await tx.query("UPDATE profile_notice SET appeal_state='open', appeal_text=$2, appealed_at=clock_timestamp() WHERE id=$1", [notice, text]);
    return true;
  });
}

export type AppealItem = {
  id: string; name: string; username: string; decision: 'clear' | 'suspend'; reason: keyof typeof reportReasons;
  headline_before: string; bio_before: string; appeal_text: string; appealed_at: Date;
};

// Só moderação. Recursos de quem é o próprio moderador não aparecem.
export async function appealQueue(db: Queryable, viewer: string, token: string) {
  if (!isModerator(viewer)) return;
  await requireActiveFactor(db, viewer, 'moderator', token);
  const { rows } = await db.query<AppealItem>(`
    SELECT n.id, a.name, a.username, n.decision, n.reason, n.headline_before, n.bio_before, n.appeal_text, n.appealed_at
    FROM profile_notice n JOIN account a ON a.id=n.target_id
    WHERE n.appeal_state='open' AND n.target_id<>$1 ORDER BY n.appealed_at, n.id LIMIT 100`, [viewer]);
  return rows;
}

export async function decideAppeal(db: Database, actor: string, token: string, notice: string, decision: string) {
  if (!isModerator(actor)) throw new PostError(403, 'Apenas a moderação decide recursos.');
  if (!(appealDecisions as readonly string[]).includes(decision) || !idPattern.test(notice)) throw new PostError(400, 'Decisão inválida.');
  return run(db, async tx => {
    if (!await lockSession(tx, actor, hashToken(token))) throw new PostError(403, 'Sessão inválida.');
    await requireActiveFactor(tx, actor, 'moderator', token);
    const { rows: [row] } = await tx.query<{ target_id: string; suspended_until: Date | null; headline_before: string; bio_before: string; languages_before: string[] }>(`
      SELECT target_id, suspended_until, headline_before, bio_before, languages_before FROM profile_notice
      WHERE id=$1 AND appeal_state='open' AND target_id<>$2 FOR UPDATE`, [notice, actor]).catch(accessLockError);
    if (!row) throw new PostError(409, 'Recurso inexistente ou já decidido.');
    if (decision === 'accept') {
      // Mesma chave do Feed: suspensões da mesma conta se serializam.
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.suspension'), hashtext($1))", [row.target_id]);
      // Só levanta a suspensão que este aviso criou; uma suspensão mais nova (outra decisão) fica.
      // Compara dentro do banco (microssegundos); um Date do JavaScript perderia precisão.
      if (row.suspended_until) await tx.query(`DELETE FROM account_feed_suspension s USING profile_notice n
        WHERE n.id=$1 AND s.account_id=n.target_id AND s.until=n.suspended_until`, [notice]);
      // Só devolve o texto se a pessoa ainda não escreveu outro.
      await tx.query(`UPDATE dev_profile SET headline=$2, bio=$3, languages=$4, updated_at=now()
        WHERE account_id=$1 AND headline='' AND bio='' AND languages='{}'`, [row.target_id, row.headline_before, row.bio_before, row.languages_before]);
    }
    await tx.query(`UPDATE profile_notice SET appeal_state=$2, appeal_handled_by=$3, appeal_decided_at=clock_timestamp() WHERE id=$1`,
      [notice, decision === 'accept' ? 'accepted' : 'upheld', actor]);
    await tx.query('INSERT INTO post_action (actor_id, target_id, post_id, action, detail) VALUES ($1,$2,NULL,$3,$4)',
      [actor, row.target_id, `profile-appeal-${decision}`, '']);
    return true;
  });
}
