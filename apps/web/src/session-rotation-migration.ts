// Rotação do token de sessão (LGPD seção 3; session-rotation.ts). Aditiva: quatro colunas novas em session e dois índices; nenhuma linha
// existente muda de valor e nenhum comportamento padrão muda sem a primeira rotação.
// family: identifica a cadeia de tokens de uma mesma sessão de navegador (cada rotação cria uma linha nova na mesma família). Linhas antigas
//   ganham uma família própria. issued_at: quando o token atual foi emitido (nulo nas linhas antigas: vale created_at).
// rotated_to / rotated_at: a linha que foi trocada guarda o hash do sucessor e a hora; ela continua valendo só pela janela curta de tolerância
//   (expires_at é encurtado) e depois fica como marca para detectar a reutilização do token antigo. A limpeza a guarda por 2 dias.
export const sessionRotationMigration = {
  version: 1050,
  sql: `
    ALTER TABLE session
      ADD COLUMN family uuid NOT NULL DEFAULT gen_random_uuid(),
      ADD COLUMN issued_at timestamptz,
      ADD COLUMN rotated_to text CHECK (rotated_to IS NULL OR rotated_to ~ '^[0-9a-f]{64}$'),
      ADD COLUMN rotated_at timestamptz;
    CREATE INDEX session_by_family ON session (family);
    CREATE INDEX session_rotated_at ON session (rotated_at) WHERE rotated_to IS NOT NULL
  `
} as const;
