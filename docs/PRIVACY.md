# Inventário preliminar de dados

| Dados | Finalidade e origem | Retenção atual |
| --- | --- | --- |
| Nome, e-mail e hash de senha | Cadastro e autenticação, fornecidos pelo titular | Vida da conta. Exclusão pelo próprio titular em Configurações, com carência de 7 dias (cancelável com a senha); depois disso a conta é anonimizada |
| Cookie de sessão e hash | Autenticação no navegador e revogação | Validade de 24 horas. Limpeza de registros vencidos pendente |
| IP em memória | Limitação de tentativas no servidor | Janela de um minuto. Entradas são limpas por novas tentativas ou reinício |
| Papel, membro e referência ao criador | Administração de acesso ao workspace | Vínculo até revogação. Metadados de convites permanecem para consulta |
| Conteúdo, autor e horários de mensagens | Comunicação, fornecidos por membros | Persistência local. Política de retenção e exclusão pendente |
| Identificador, nome e último contato do dispositivo | Identidade e disponibilidade, fornecidos pelo Bridge | Revogação bloqueia o token. Limpeza de histórico pendente |

Nenhum SDK de publicidade ou telemetria é usado nesta fase. O inventário, o fluxo de acesso, correção, exclusão e exportação de dados e a resposta a incidentes precisam de revisão antes da abertura a usuários. Avalie finalidade, base legal e fornecedores conforme a operação real. O inventário registra o comportamento observado do código.

## Retenção configurável (migração 1040)

Um agendador só (`apps/web/src/retention.ts`) roda a cada `TALKBYTE_RETENTION_INTERVAL_MINUTES` (padrão 10). Valor ausente ou inválido volta ao padrão; `0` desliga a tarefa onde indicado; valor abaixo do piso vira o piso. Cada tarefa tem trava consultiva própria e grava a CONTAGEM do que apagou em `retention_run` (sem dados pessoais). Todos os prazos abaixo são propostas técnicas, não prazos legais.

| Variável | Padrão | Piso | O que apaga | Situação |
| --- | --- | --- | --- | --- |
| (fixo) | sessão vencida há 1 h | | sessões expiradas | ligada |
| (fixo) | exclusão de conta pedida há 7 dias | | anonimização agendada pelo titular | ligada |
| `TALKBYTE_RETENTION_LOGIN_CHALLENGE_HOURS` | 24 | 1 | desafios de login vencidos | ligada |
| `TALKBYTE_RETENTION_TRUSTED_DEVICE_GRACE_DAYS` | 7 | 1 | dispositivos lembrados já vencidos | ligada |
| `TALKBYTE_RETENTION_CODE_MISS_DAYS` | 7 | 1 | registros de código errado (limitador) | ligada |
| `TALKBYTE_RETENTION_TRACKING_CODE_DAYS` | 90 | 30 | invalida o código de acompanhamento de solicitação pública encerrada (protocolo, datas e situação ficam) | ligada; 0 desliga |
| `TALKBYTE_RETENTION_FEED_IMPORT_DAYS` | 180 | 30 | log de importações do Feed pessoal (só contagens) | ligada; 0 desliga |
| `TALKBYTE_RETENTION_REQUEST_TEXT_DAYS` | 0 (desligada) | 365 | texto, contato e resposta de solicitações do titular encerradas | PENDENTE_DE_VALIDACAO (jurídico) |
| `TALKBYTE_RETENTION_AUDIT_DAYS` | 0 (desligada) | 180 | auditoria de moderação do Feed e de comunidades | PENDENTE_DE_VALIDACAO (Marco Civil e jurídico) |
| `TALKBYTE_RETENTION_FEED_ENTRY_DAYS` | 0 (desligada) | 90 | itens importados não favoritos do Feed pessoal | decisão de produto |
| `TALKBYTE_RETENTION_RUN_LOG_DAYS` | 400 | 90 | o próprio histórico de execuções | ligada |

O TalkByte não guarda registros de acesso a aplicação nem conteúdo de conversas por obrigação legal; qualquer prazo do Marco Civil, fiscal ou de incidentes (mínimo de 5 anos) fica PENDENTE_DE_VALIDACAO e, por isso, as tarefas que poderiam tocar nesses registros nascem desligadas. Mensagens e posts apagados pelo titular ou na exclusão da conta entram no registro de exclusões (`deletion_ledger`, só tipo e identificador) para não voltarem numa restauração; o registro não tem prazo de expiração, porque expirá-lo reabriria a janela de ressurgimento enquanto existir backup antigo.
