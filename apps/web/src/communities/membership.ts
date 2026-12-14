import type { Database } from '../database.ts';
import { invalidate } from '../workspace-events.ts';
import { validateInput } from './rules.ts';
import type { CommunityInput } from './rules.ts';
import { CommunityError, audit, lockMembers, run, session, unavailable } from './shared.ts';
import type { Visibility } from './shared.ts';

export async function createCommunity(db: Database, account: string, token: string, input: CommunityInput) {
  const data = validateInput(input);
  if (!data) throw new CommunityError(400, 'Revise nome, descrição, tema, linguagem, idioma e visibilidade.');
  try {
    return await run(db, async tx => {
      await session(tx, account, token);
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.community.create'), hashtext($1))", [account]);
      const { rows: [owned] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM community WHERE owner_id=$1', [account]);
      if (Number(owned.total) >= 5) throw new CommunityError(429, 'Limite de 5 comunidades por conta.');
      const { rows: [created] } = await tx.query<{ id: string }>(`
        INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [data.slug, data.name, data.description, data.topic, data.language, data.locale, data.visibility, account]);
      await tx.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active')", [created.id, account]);
      await tx.query("INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1)", [created.id]);
      await audit(tx, created.id, account, null, 'create');
      return created.id;
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      throw new CommunityError(409, 'Já existe uma comunidade com esse endereço.');
    }
    throw error;
  }
}

export async function joinCommunity(db: Database, account: string, token: string, community: string) {
  return run(db, async tx => {
    await session(tx, account, token);
    const { rows: [target] } = await tx.query<{ visibility: Visibility }>('SELECT visibility FROM community WHERE id=$1', [community]);
    if (!target) throw unavailable();
    // Ordem: sessão → taxa por conta (advisory) → associação. A contagem usa o registro de ações:
    // sair e pedir de novo continua contando, e pedidos paralelos em outras comunidades esperam a vez.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.community.join'), hashtext($1))", [account]);
    const current = (await lockMembers(tx, community, [account])).get(account);
    if (current?.state === 'active' || current?.state === 'pending') return current.state;
    if (current?.state === 'expelled') throw new CommunityError(403, 'Você foi expulso desta comunidade.');
    const { rows: [recent] } = await tx.query<{ requests: number; total: number }>(`
      SELECT count(*) FILTER (WHERE action='request')::int AS requests, count(*)::int AS total FROM community_action
      WHERE actor_id=$1 AND action IN ('join','request') AND created_at > clock_timestamp() - interval '1 hour'`, [account]);
    if (target.visibility === 'approval' && Number(recent.requests) >= 10) throw new CommunityError(429, 'Muitos pedidos de entrada. Aguarde.', 3600);
    if (Number(recent.total) >= 30) throw new CommunityError(429, 'Muitas entradas em comunidades. Aguarde.', 3600);
    const state = target.visibility === 'public' ? 'active' : 'pending';
    await tx.query(`INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,$3)
      ON CONFLICT (community_id, account_id) DO UPDATE SET state=EXCLUDED.state, role='member',
        joined_at=clock_timestamp(), access_version=gen_random_uuid()`, [community, account, state]);
    await audit(tx, community, account, account, state === 'active' ? 'join' : 'request');
    return state;
  });
}

export async function leaveCommunity(db: Database, account: string, token: string, community: string) {
  return run(db, async tx => {
    await session(tx, account, token);
    const current = (await lockMembers(tx, community, [account])).get(account);
    if (!current || (current.state !== 'active' && current.state !== 'pending')) throw unavailable();
    if (current.owner) throw new CommunityError(409, 'O dono não pode sair sem um sucessor.');
    await tx.query("UPDATE community_member SET state='left', role='member', access_version=gen_random_uuid() WHERE community_id=$1 AND account_id=$2",
      [community, account]);
    await invalidate(tx, current.access_version);
    await audit(tx, community, account, account, current.state === 'pending' ? 'cancel' : 'leave');
    return true;
  });
}

export async function setVisibility(db: Database, account: string, token: string, community: string, visibility: string) {
  if (visibility !== 'public' && visibility !== 'approval') throw new CommunityError(400, 'Visibilidade inválida.');
  return run(db, async tx => {
    await session(tx, account, token);
    const { rows } = await tx.query('UPDATE community SET visibility=$3 WHERE id=$1 AND owner_id=$2 RETURNING id', [community, account, visibility]);
    if (!rows.length) throw new CommunityError(403, 'Só o dono altera a visibilidade.');
    await audit(tx, community, account, null, 'visibility', visibility);
    return true;
  });
}
