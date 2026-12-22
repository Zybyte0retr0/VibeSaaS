// Vários adaptadores no mesmo computador (#132/#133). A execução ativa passa a ser uma por computador E adaptador: antes, o índice por
// computador deixava o Ollama ocupado bloquear os outros. Não toca em colunas, CHECKs nem em talkbyte_device_allows, que seguem com cada
// adaptador (1065/1066). O teto de quatro execuções por conta continua em agent-sessions.ts.
export const multiAdapterMigration = {
  version: 1070,
  sql: `
    CREATE UNIQUE INDEX agent_job_active_adapter ON agent_job(device_id, adapter) WHERE state IN ('pending', 'running', 'cancelling');
    DROP INDEX agent_job_active_device;
  `
} as const;
