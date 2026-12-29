import type { Database } from './database.ts';
import { syncHeadFile } from './audit-chain.ts';
import { sweepDeletions } from './deletion-sweep.ts';
import { expireGuests } from './guest-expiry.ts';
import { purgeImages } from './feed-images.ts';
import { syncLedgerFile } from './lifecycle.ts';
import { cleanupSessions, underPressure } from './session-cleanup.ts';

// Agendador único de retenção (LGPD, seção 10). Um timer para tudo, nunca um por item. Cada tarefa roda em lotes de transação curta com
// trava consultiva de transação própria (duas instâncias nunca executam a mesma tarefa ao mesmo tempo), SKIP LOCKED nas linhas, nada sob
// pressão do pool e idempotência total: rodar de novo apaga só o que ainda venceu. Cada execução que apaga algo grava a CONTAGEM em
// retention_run (sem dados pessoais). Prazos por variável de ambiente; 0 desliga a tarefa. Os padrões só apagam o que já não serve a nada:
// credenciais e desafios vencidos. Tudo que pode ser obrigação de guarda (registros de auditoria, texto de solicitações do titular,
// itens do Feed pessoal) fica LIGADO SÓ por escolha explícita, depois da validação jurídica dos prazos (PENDENTE_DE_VALIDACAO).

export type RetentionConfig = {
  loginChallengeHours: number; trustedDeviceGraceDays: number; codeMissDays: number; trackingCodeDays: number;
  requestTextDays: number; auditDays: number; auditTrailDays: number; feedImportDays: number; feedEntryDays: number; runLogDays: number; intervalMinutes: number;
  securityAlertDays: number; seenDeviceDays: number; loginMissDays: number; limitNoticeDays: number; feedNoticeDays: number;
};

// Valor ausente ou inválido volta ao padrão. 0 = desligado (onde permitido). Abaixo do piso vira o piso (nunca apaga mais cedo que o seguro).
function amount(env: NodeJS.ProcessEnv, name: string, fallback: number, floor: number, canDisable = true) {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^\d{1,5}$/.test(raw.trim())) return fallback;
  const value = Number(raw.trim());
  if (value === 0) return canDisable ? 0 : fallback;
  return Math.min(Math.max(value, floor), 36_500);
}

export function retentionConfig(env: NodeJS.ProcessEnv = process.env): RetentionConfig {
  return {
    loginChallengeHours: amount(env, 'TALKBYTE_RETENTION_LOGIN_CHALLENGE_HOURS', 24, 1, false),
    trustedDeviceGraceDays: amount(env, 'TALKBYTE_RETENTION_TRUSTED_DEVICE_GRACE_DAYS', 7, 1, false),
    codeMissDays: amount(env, 'TALKBYTE_RETENTION_CODE_MISS_DAYS', 7, 1, false),
    trackingCodeDays: amount(env, 'TALKBYTE_RETENTION_TRACKING_CODE_DAYS', 90, 30),
    requestTextDays: amount(env, 'TALKBYTE_RETENTION_REQUEST_TEXT_DAYS', 0, 365),
    auditDays: amount(env, 'TALKBYTE_RETENTION_AUDIT_DAYS', 0, 180),
    auditTrailDays: amount(env, 'TALKBYTE_RETENTION_AUDIT_TRAIL_DAYS', 0, 180),
    feedImportDays: amount(env, 'TALKBYTE_RETENTION_FEED_IMPORT_DAYS', 180, 30),
    feedEntryDays: amount(env, 'TALKBYTE_RETENTION_FEED_ENTRY_DAYS', 0, 90),
    runLogDays: amount(env, 'TALKBYTE_RETENTION_RUN_LOG_DAYS', 400, 90, false),
    intervalMinutes: amount(env, 'TALKBYTE_RETENTION_INTERVAL_MINUTES', 10, 1, false),
    securityAlertDays: amount(env, 'TALKBYTE_RETENTION_SECURITY_ALERT_DAYS', 90, 30, false),
    seenDeviceDays: amount(env, 'TALKBYTE_RETENTION_SEEN_DEVICE_DAYS', 180, 30, false),
    loginMissDays: amount(env, 'TALKBYTE_RETENTION_LOGIN_MISS_DAYS', 1, 1, false),
    limitNoticeDays: amount(env, 'TALKBYTE_RETENTION_LIMIT_NOTICE_DAYS', 7, 1, false),
    feedNoticeDays: amount(env, 'TALKBYTE_RETENTION_FEED_NOTICE_DAYS', 90, 7, false)
  };
}

type Job = { name: string; lock: number; sql: string; params: unknown[] };
const limit = ' LIMIT $2::int';

// $1 = prazo, $2 = tamanho do lote. SQL fixo, sem interpolação de valores.
function jobs(config: RetentionConfig): Job[] {
  const list: Job[] = [
    { name: 'login_challenge', lock: 10, params: [config.loginChallengeHours], sql: `DELETE FROM account_login_challenge WHERE token_hash IN (
      SELECT token_hash FROM account_login_challenge WHERE expires_at < clock_timestamp() - make_interval(hours => $1::int)
      ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'passkey_challenge', lock: 23, params: [config.loginChallengeHours], sql: `DELETE FROM account_passkey_challenge WHERE token_hash IN (
      SELECT token_hash FROM account_passkey_challenge WHERE expires_at < clock_timestamp() - make_interval(hours => $1::int)
      ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'trusted_device', lock: 11, params: [config.trustedDeviceGraceDays], sql: `DELETE FROM account_trusted_device WHERE id IN (
      SELECT id FROM account_trusted_device WHERE expires_at < clock_timestamp() - make_interval(days => $1::int)
      ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'code_miss', lock: 12, params: [config.codeMissDays], sql: `DELETE FROM account_code_miss WHERE id IN (
      SELECT id FROM account_code_miss WHERE at < clock_timestamp() - make_interval(days => $1::int) ORDER BY at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'feed_import_log', lock: 13, params: [config.feedImportDays], sql: `DELETE FROM feed_import WHERE id IN (
      SELECT id FROM feed_import WHERE imported_at < clock_timestamp() - make_interval(days => $1::int) ORDER BY imported_at${limit} FOR UPDATE SKIP LOCKED)` },
    // Código de acompanhamento de solicitação pública encerrada: o hash é trocado por um aleatório sem origem (a restrição exige um hash),
    // então o código antigo deixa de funcionar. O protocolo, as datas e a situação ficam como prova do atendimento.
    { name: 'tracking_code', lock: 14, params: [config.trackingCodeDays], sql: `UPDATE privacy_request SET tracking_expired_at = clock_timestamp(),
      tracking_hash = encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex') WHERE id IN (
      SELECT id FROM privacy_request WHERE channel = 'public' AND tracking_expired_at IS NULL AND closed_at < clock_timestamp() - make_interval(days => $1::int)
      ORDER BY closed_at${limit} FOR UPDATE SKIP LOCKED)` },
    // Texto do pedido (detalhe, contato, resposta) de solicitações já encerradas. Protocolo, tipo, datas e linha do tempo permanecem.
    { name: 'request_text', lock: 15, params: [config.requestTextDays], sql: `UPDATE privacy_request SET detail = NULL, contact = NULL, response = NULL WHERE id IN (
      SELECT id FROM privacy_request WHERE closed_at < clock_timestamp() - make_interval(days => $1::int)
        AND (detail IS NOT NULL OR contact IS NOT NULL OR response IS NOT NULL) ORDER BY closed_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'post_action_audit', lock: 16, params: [config.auditDays], sql: `DELETE FROM post_action WHERE id IN (
      SELECT id FROM post_action WHERE created_at < clock_timestamp() - make_interval(days => $1::int) ORDER BY created_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'community_action_audit', lock: 17, params: [config.auditDays], sql: `DELETE FROM community_action WHERE id IN (
      SELECT id FROM community_action WHERE created_at < clock_timestamp() - make_interval(days => $1::int) ORDER BY created_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'feed_entry', lock: 18, params: [config.feedEntryDays], sql: `DELETE FROM feed_entry e USING (
      SELECT account_id, url FROM feed_entry WHERE NOT favorite AND imported_at < clock_timestamp() - make_interval(days => $1::int)
      ORDER BY imported_at${limit} FOR UPDATE SKIP LOCKED) old WHERE e.account_id = old.account_id AND e.url = old.url` },
    // Trilha unificada de auditoria (audit_event, migração 1042). Desligada por padrão (prazo PENDENTE_DE_VALIDACAO). O gatilho só aceita o
    // DELETE com talkbyte.audit_retention = on, definido aqui, dentro desta instrução. Incidentes (incident, incident_event) NUNCA entram em
    // tarefa de retenção: guarda mínima de 5 anos e o banco recusa qualquer DELETE.
    { name: 'audit_trail', lock: 20, params: [config.auditTrailDays], sql: `WITH gate AS (SELECT set_config('talkbyte.audit_retention', 'on', true) AS flag)
      DELETE FROM audit_event WHERE id IN (SELECT id FROM audit_event, gate WHERE gate.flag = 'on'
        AND at < clock_timestamp() - make_interval(days => $1::int) ORDER BY at${limit} FOR UPDATE OF audit_event SKIP LOCKED)` },
    // Retenção de mensagens por workspace (migração 1043): só onde o dono escolheu um prazo E ele já passou da data de vigência (aviso aos membros
    // antes). Canais e respostas de thread; mensagens diretas ficam de fora. O texto vira o marcador de 1 caractere e o gatilho grava o registro de
    // exclusões (deletion_ledger), do mesmo jeito que o autor apagando a própria mensagem. $1 é só um valor fixo para o executor.
    { name: 'workspace_message_retention', lock: 21, params: [1], sql: `WITH old AS (
        SELECT m.id FROM workspace_policy p JOIN channel c ON c.workspace_id = p.workspace_id JOIN message m ON m.channel_id = c.id
        WHERE p.message_retention_days IS NOT NULL AND p.retention_effective_at <= clock_timestamp() AND m.deleted_at IS NULL AND $1::int > 0
          AND m.created_at < clock_timestamp() - make_interval(days => p.message_retention_days)
        ORDER BY m.id${limit} FOR UPDATE OF m SKIP LOCKED),
      mentions AS (DELETE FROM mention WHERE message_id IN (SELECT id FROM old))
      UPDATE message SET body = '.', deleted_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id IN (SELECT id FROM old)` },
    { name: 'workspace_reply_retention', lock: 22, params: [1], sql: `UPDATE channel_reply SET body = '.', deleted_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id IN (
      SELECT r.id FROM workspace_policy p JOIN channel c ON c.workspace_id = p.workspace_id JOIN message m ON m.channel_id = c.id JOIN channel_reply r ON r.parent_id = m.id
      WHERE p.message_retention_days IS NOT NULL AND p.retention_effective_at <= clock_timestamp() AND r.deleted_at IS NULL AND $1::int > 0
        AND r.created_at < clock_timestamp() - make_interval(days => p.message_retention_days)
      ORDER BY r.id${limit} FOR UPDATE OF r SKIP LOCKED)` },
    // Alertas de segurança da conta (migração 1051): vistos ou não, somem depois do prazo. Aparelhos conhecidos (só a impressão digital) sem uso
    // por 180 dias voltam a ser "novos". Concessões de passkey (migração 1052) vencidas há mais de um dia.
    { name: 'security_alert', lock: 24, params: [config.securityAlertDays], sql: `DELETE FROM security_alert WHERE id IN (
      SELECT id FROM security_alert WHERE created_at < clock_timestamp() - make_interval(days => $1::int) ORDER BY id${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'seen_device', lock: 25, params: [config.seenDeviceDays], sql: `DELETE FROM account_seen_device WHERE (account_id, fingerprint) IN (
      SELECT account_id, fingerprint FROM account_seen_device WHERE last_seen_at < clock_timestamp() - make_interval(days => $1::int)
      ORDER BY last_seen_at${limit} FOR UPDATE SKIP LOCKED)` },
    // Contadores de senha errada por conta (migração 1060): a janela do limite é de 15 minutos; o resto é só margem.
    { name: 'login_miss', lock: 27, params: [config.loginMissDays], sql: `DELETE FROM login_miss WHERE id IN (
      SELECT id FROM login_miss WHERE at < clock_timestamp() - make_interval(days => $1::int) ORDER BY at${limit} FOR UPDATE SKIP LOCKED)` },
    // Código do responsável vencido (migração 1079): some; o identificador fica no registro de exclusões.
    { name: 'recovery_code', lock: 40, params: [1], sql: `DELETE FROM account_recovery_pending WHERE id IN (
      SELECT id FROM account_recovery_pending WHERE expires_at < clock_timestamp() AND $1::int > 0 ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    // Status vencido (já não aparece na leitura) e silenciamento vencido (já não vale).
    { name: 'account_status', lock: 43, params: [1], sql: `DELETE FROM account_status WHERE account_id IN (
      SELECT account_id FROM account_status WHERE expires_at < clock_timestamp() AND $1::int > 0 ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'account_mute', lock: 44, params: [1], sql: `DELETE FROM account_mute WHERE id IN (
      SELECT id FROM account_mute WHERE until_at < clock_timestamp() AND $1::int > 0 ORDER BY until_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'stepup_grant', lock: 26, params: [1], sql: `DELETE FROM account_stepup_grant WHERE (family, purpose) IN (
      SELECT family, purpose FROM account_stepup_grant WHERE expires_at < clock_timestamp() - make_interval(days => $1::int)
      ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    // Histórico de chat de IA que o dono ligou (7, 30 ou 90 dias): o vencimento é por mensagem.
    { name: 'agent_chat_message', lock: 28, params: [1], sql: `DELETE FROM agent_chat_message WHERE id IN (
      SELECT id FROM agent_chat_message WHERE expires_at < clock_timestamp() AND $1::int > 0 ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    // Avisos de limite (migração 1068): só metadados, prazo curto. O medidor fica enquanto o reset informado for futuro.
    { name: 'limit_notice', lock: 29, params: [config.limitNoticeDays], sql: `DELETE FROM limit_notice WHERE id IN (
      SELECT id FROM limit_notice WHERE created_at < clock_timestamp() - make_interval(days => $1::int)
      ORDER BY created_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'limit_meter', lock: 30, params: [config.limitNoticeDays], sql: `DELETE FROM limit_meter WHERE (device_id, provider, model) IN (
      SELECT device_id, provider, model FROM limit_meter
      WHERE GREATEST(observed_at, COALESCE(reset_at, observed_at)) < clock_timestamp() - make_interval(days => $1::int)
      ORDER BY observed_at${limit} FOR UPDATE SKIP LOCKED)` },
    // Inscrição push sem sessão viva da família que a criou (saiu, expirou ou foi revogada): nunca mais receberia nada.
    { name: 'push_subscription', lock: 31, params: [1], sql: `DELETE FROM push_subscription WHERE id IN (
      SELECT p.id FROM push_subscription p WHERE $1::int > 0 AND NOT EXISTS (SELECT 1 FROM session s WHERE s.account_id = p.account_id
        AND s.family = p.session_family AND s.expires_at > clock_timestamp())
      ORDER BY p.created_at${limit} FOR UPDATE OF p SKIP LOCKED)` },
    // Nome de usuário antigo reservado após troca (migração 1076): sai no fim do prazo.
    { name: 'username_quarantine', lock: 39, params: [1], sql: `DELETE FROM username_quarantine WHERE visual_key IN (
      SELECT visual_key FROM username_quarantine WHERE expires_at < clock_timestamp() AND $1::int > 0 ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    // Vínculo celular x computador (migração 1069): código vencido, pedido sem resposta, família de sessão que não existe mais e
    // aparelho sem uso há 90 dias ou sem computador.
    { name: 'device_link_code', lock: 32, params: [1], sql: `DELETE FROM device_link_code WHERE id IN (
      SELECT id FROM device_link_code WHERE expires_at < clock_timestamp() AND $1::int > 0 ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'device_link_request', lock: 33, params: [1], sql: `DELETE FROM device_link WHERE id IN (
      SELECT id FROM device_link WHERE approved_at IS NULL AND expires_at < clock_timestamp() AND $1::int > 0 ORDER BY expires_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'device_phone_session', lock: 34, params: [1], sql: `DELETE FROM device_phone_session WHERE family IN (
      SELECT p.family FROM device_phone_session p WHERE $1::int > 0 AND NOT EXISTS (SELECT 1 FROM session s WHERE s.family = p.family
        AND s.expires_at > clock_timestamp()) ORDER BY p.family${limit} FOR UPDATE OF p SKIP LOCKED)` },
    { name: 'device_phone', lock: 35, params: [90], sql: `DELETE FROM device_phone WHERE id IN (
      SELECT p.id FROM device_phone p WHERE p.last_used_at < clock_timestamp() - make_interval(days => $1::int)
        OR (NOT EXISTS (SELECT 1 FROM device_link l WHERE l.phone_id = p.id)
          -- Com sessão viva o aparelho fica: apagá-lo tiraria a restrição dela (ela é encerrada no próximo acesso).
          AND NOT EXISTS (SELECT 1 FROM device_phone_session ps JOIN session s ON s.family = ps.family
            WHERE ps.phone_id = p.id AND s.expires_at > clock_timestamp()))
      ORDER BY p.created_at${limit} FOR UPDATE OF p SKIP LOCKED)` },
    // Avisos do Feed (migração 1072): lidos ou não, somem depois do prazo.
    { name: 'feed_notification', lock: 36, params: [config.feedNoticeDays], sql: `DELETE FROM feed_notification WHERE id IN (
      SELECT id FROM feed_notification WHERE created_at < clock_timestamp() - make_interval(days => $1::int)
      ORDER BY created_at${limit} FOR UPDATE SKIP LOCKED)` },
    { name: 'run_log', lock: 19, params: [config.runLogDays], sql: `DELETE FROM retention_run WHERE id IN (
      SELECT id FROM retention_run WHERE at < clock_timestamp() - make_interval(days => $1::int) ORDER BY at${limit} FOR UPDATE SKIP LOCKED)` }
  ];
  const off: Record<string, number> = {
    tracking_code: config.trackingCodeDays, request_text: config.requestTextDays, post_action_audit: config.auditDays,
    community_action_audit: config.auditDays, audit_trail: config.auditTrailDays, feed_entry: config.feedEntryDays, feed_import_log: config.feedImportDays
  };
  return list.filter(job => off[job.name] !== 0);
}

export const retentionBatch = 500;
const maxBatches = 20;

// Retorna quantas linhas a tarefa tratou; -1 se outra instância estava rodando; -2 se o pool estava sob pressão.
async function runJob(db: Database, job: Job, batch: number) {
  let total = 0;
  for (let round = 0; round < maxBatches; round++) {
    if (underPressure(db)) return total || -2;
    const count = await db.transaction(async tx => {
      const { rows: [lock] } = await tx.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtext('talkbyte.retention'), $1::int) AS locked", [job.lock]);
      if (!lock?.locked) return -1;
      return (await tx.query(job.sql, [job.params[0], batch])).affectedRows ?? 0;
    });
    if (count < 0) return total || -1;
    total += count;
    if (count < batch) break;
  }
  return total;
}

export type RetentionReport = Record<string, number>;

// Executa todas as tarefas uma vez (sessões e exclusões de conta vencidas incluídas). Erro de uma tarefa não impede as outras.
export async function runRetention(db: Database, env: NodeJS.ProcessEnv = process.env, batch = retentionBatch): Promise<RetentionReport> {
  const config = retentionConfig(env);
  const report: RetentionReport = {};
  const attempt = async (name: string, work: () => Promise<number>) => {
    try { report[name] = await work(); } catch { report[name] = -3; console.error(`Falha na tarefa de retenção ${name}.`); }
  };
  await attempt('sessions', () => cleanupSessions(db));
  await attempt('account_deletions', () => sweepDeletions(db));
  await attempt('guest_expiry', () => expireGuests(db, batch));
  await attempt('feed_images', () => purgeImages(db));
  for (const job of jobs(config)) await attempt(job.name, () => runJob(db, job, batch));
  const logged = Object.entries(report).filter(([name, removed]) => removed > 0 && name !== 'run_log');
  if (logged.length) {
    try {
      await db.query('INSERT INTO retention_run (job, removed) SELECT * FROM unnest($1::text[], $2::int[])', [logged.map(([name]) => name), logged.map(([, removed]) => removed)]);
    } catch { console.error('Falha ao registrar a execução da retenção.'); }
  }
  return report;
}

// Um timer só. Nunca sobrepõe execuções; com TALKBYTE_DELETION_LEDGER_FILE também mantém o arquivo do registro de exclusões em dia.
export function startRetention(db: Database, env: NodeJS.ProcessEnv = process.env, intervalMs = retentionConfig(env).intervalMinutes * 60_000) {
  let running = false;
  let exported = '';
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await runRetention(db, env);
      const file = env.TALKBYTE_DELETION_LEDGER_FILE;
      if (file) {
        const { rows: [mark] } = await db.query<{ last: string | null }>('SELECT max(id)::text AS last FROM deletion_ledger');
        if ((mark?.last ?? '') !== exported) { await syncLedgerFile(db, file); exported = mark?.last ?? ''; }
      }
      const head = env.TALKBYTE_AUDIT_HEAD_FILE;
      if (head) {
        // Cópia externa do hash da ponta da trilha (audit-chain.ts). Divergência vai ao log do servidor (sem dados) e a tela de verificação mostra o estado.
        const checked = await syncHeadFile(db, head).catch(() => ({ state: 'unreadable' as const }));
        if (checked.state === 'cut' || checked.state === 'altered' || checked.state === 'unreadable') console.error('Cópia externa da trilha de auditoria divergente ou ilegível.');
      }
    } catch { console.error('Falha ao executar a retenção de dados.'); }
    finally { running = false; }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
