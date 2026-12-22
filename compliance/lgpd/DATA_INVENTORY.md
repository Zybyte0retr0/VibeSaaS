# Inventário técnico de dados (LGPD, art. 37) · rascunho

Consulte o [dicionário por coluna](FIELDS.md) e as [limitações da fase 8](../../docs/LGPD_FASE8.md).

Fonte: esquema do banco (`apps/web/src/*migration*.ts`) e `docs/PRIVACY.md`. Bases legais, retenção definitiva e papéis: **PENDENTE_DE_VALIDACAO** (jurídico e dono). Sem dados reais.

| Categoria | Tabelas ou origem | Finalidade técnica | Titular | Destinatários | Retenção hoje |
|---|---|---|---|---|---|
| Cadastro | `account` (e-mail, nome, usuário, código público, tema, preferências) | conta e funcionamento | usuário | nenhum externo | até exclusão; depois anonimização |
| Credenciais | `account.password` (scrypt), `account_totp` (cifrado AES-GCM), `account_recovery_code` (hash) | autenticação | usuário | nenhum | até exclusão |
| Sessões | `session` (hash do token, validade, última atividade, resumo navegador/sistema) | autenticação e segurança | usuário | nenhum | validade 24 h; vencidas limpas (`session-cleanup.ts`) |
| Mensagens e conteúdo | `message`, `channel_reply`, `direct_message`, `community_message`, `post`, `post_comment`, `post_reaction`, `post_image` (prints em `<dados>/feed-images`), `skill`, `feed_*` | comunicação e colaboração | usuário e organização | participantes da sala | até apagar ou exclusão da conta (texto das mensagens segue como "Conta removida") |
| Workspaces | `workspace`, `membership`, `invitation` | controle de acesso | membros | membros | vínculo até revogação |
| Bridge | `device`, `agent_job`, `remote_session*` (auditoria sem conteúdo) | dispositivos e agentes | dono do workspace | nenhum | até revogação ou exclusão |
| Preferências opcionais | `consent_record` (imutável) | comprovar e revogar escolhas | usuário | nenhum | até exclusão da conta |
| Solicitações LGPD | `privacy_request`, `privacy_request_event` | atender o art. 18 | titular | responsáveis de privacidade e dono do workspace (quando for dele) | metadados após exclusão; textos e contato apagados |
| Documentos legais | `legal_document`, `legal_acceptance` | transparência e aceite | usuário | nenhum | aceite apagado na exclusão (PENDENTE_DE_VALIDACAO: prova de aceite) |
| Incidentes de segurança (fase 3) | `incident`, `incident_event` (categorias de dados, CONTAGEM de titulares, critérios e decisões; sem dados pessoais nem conteúdo) | atender a LGPD art. 48 e manter o registro | responsáveis de privacidade | responsáveis e, por envio manual, ANPD, controlador ou jurídico | mínimo de 5 anos (PENDENTE_DE_VALIDACAO); sem DELETE |
| Passkeys (fase 6) | `account_passkey` (id da credencial, chave pública, contador, rótulo, datas) e `account_passkey_challenge` (hash do desafio, 5 minutos) | autenticação | usuário | nenhum | até remover ou excluir a conta; sem chave privada nem biometria |
| Trilha de auditoria (fase 3) | `audit_event` (id da conta, ação, alvo, resultado, correlação, prefixo de IP) e a view `audit_trail` | segurança e prestação de contas (art. 37) | usuário e responsáveis | responsáveis de privacidade com 2FA | retenção opcional desligada por padrão (PENDENTE_DE_VALIDACAO) |
| IP | memória do servidor (limites de taxa); prefixo truncado (IPv4 /24, IPv6 /48) em `audit_event` | segurança | visitante e usuário | nenhum | janela de minutos em memória; o prefixo vive na trilha (retenção opcional, ver acima); o endereço inteiro nunca é gravado |

Não coletados: CPF, biometria, localização, contatos, telemetria. Prompts e respostas de IA são voláteis.

## Retenção (fase 2)

Prazos configuráveis e padrões conservadores: `docs/PRIVACY.md` (Retenção configurável). Registro de exclusões (`deletion_ledger`): só tipo e identificador, sem expiração, para impedir o ressurgimento de dados apagados após restauração. Bloqueio de dados (`data_block`): ator, solicitação e datas, sem conteúdo. PENDENTE_DE_VALIDACAO: prazos legais.
