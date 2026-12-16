// Integridade da trilha de auditoria (LGPD seção 12; audit-chain.ts). Aditiva: três colunas nulas em audit_event, uma função e um gatilho.
// Cada evento novo guarda chain_seq (1, 2, 3...), prev_hash (row_hash do anterior; 64 zeros no primeiro) e row_hash = SHA-256 de prev_hash e
// do conteúdo canônico do evento (campos separados por "|"; a restrição de cada coluna impede o separador dentro dos valores).
// O gatilho de INSERT calcula tudo sob uma trava consultiva da transação (os eventos entram um de cada vez) e exige READ COMMITTED, como as
// demais escritas do projeto. Eventos anteriores a esta migração ficam sem hash (chain_seq nulo): são contados como "anteriores à cadeia".
// Limite assumido: quem administra o banco pode refazer a cadeia inteira; por isso a tela e o script mostram o hash da ponta, para guardar
// uma cópia fora do banco. Apagar só o final da cadeia também só é percebido comparando com essa cópia. A retenção opcional apaga o começo e o
// primeiro elo restante passa a ser a âncora.
export const auditChainMigration = {
  version: 1048,
  sql: `
    ALTER TABLE audit_event ADD COLUMN chain_seq bigint, ADD COLUMN prev_hash text, ADD COLUMN row_hash text;
    CREATE UNIQUE INDEX audit_event_chain ON audit_event (chain_seq) WHERE chain_seq IS NOT NULL;
    CREATE FUNCTION talkbyte_audit_digest(prev text, seq bigint, event bigint, happened timestamptz, correlation uuid, actor uuid, kind text,
      target_kind text, target_ref text, outcome text, prefix text, workspace uuid) RETURNS text LANGUAGE sql STABLE AS $digest$
      SELECT encode(sha256(convert_to(concat_ws('|', COALESCE(prev, ''), COALESCE(seq::text, ''), COALESCE(event::text, ''),
        to_char(happened AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), COALESCE(correlation::text, ''), COALESCE(actor::text, ''),
        COALESCE(kind, ''), COALESCE(target_kind, ''), COALESCE(target_ref, ''), COALESCE(outcome, ''), COALESCE(prefix, ''),
        COALESCE(workspace::text, '')), 'UTF8')), 'hex')
    $digest$;
    CREATE FUNCTION talkbyte_audit_chain() RETURNS trigger LANGUAGE plpgsql AS $chain$
    DECLARE last_seq bigint; last_hash text;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('talkbyte.audit.chain'), 1);
      SELECT chain_seq, row_hash INTO last_seq, last_hash FROM audit_event WHERE chain_seq IS NOT NULL ORDER BY chain_seq DESC LIMIT 1;
      NEW.chain_seq := COALESCE(last_seq, 0) + 1;
      NEW.prev_hash := COALESCE(last_hash, repeat('0', 64));
      NEW.row_hash := talkbyte_audit_digest(NEW.prev_hash, NEW.chain_seq, NEW.id, NEW.at, NEW.correlation_id, NEW.actor_id, NEW.action,
        NEW.target_kind, NEW.target_ref, NEW.result, NEW.ip_prefix, NEW.workspace_id);
      RETURN NEW;
    END;
    $chain$;
    CREATE TRIGGER audit_event_chain BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION talkbyte_audit_chain()
  `
} as const;
