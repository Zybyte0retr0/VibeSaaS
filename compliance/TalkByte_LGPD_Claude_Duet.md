# TalkByte — Programa de adequação à LGPD, privacidade e segurança

**Empresa:** CEZBYTE  
**Produto:** TalkByte  
**Destinatário:** Claude Duet / agentes de engenharia responsáveis pelo projeto  
**Finalidade:** auditar, planejar, implementar, testar e documentar controles de proteção de dados.  
**Referência:** Brasil, 15/12/2026.

---

## 0. Instrução principal ao Claude Duet

Atue como uma equipe sênior de engenharia de software, arquitetura, AppSec, segurança de infraestrutura, privacidade e governança. Trabalhe exclusivamente na continuidade do TalkByte, aplicativo de comunicação e colaboração para desenvolvedores e empresas, com comunidades, mensagens, integrações de agentes de SI e Remote Control. O objetivo é reduzir os riscos de descumprimento da LGPD e preparar o produto para lançamento comercial, sem comprometer sua identidade, arquitetura ou funcionalidades existentes.

Este documento é um roteiro de engenharia e governança, não um parecer jurídico nem uma certificação. Diferencie obrigações legais aplicáveis, requisitos contratuais, recomendações técnicas e melhorias futuras. Valide as normas vigentes e encaminhe questões jurídicas, contratuais e decisões empresariais para revisão humana qualificada.

### Regras obrigatórias de execução

- [x] Leia o repositório real, instruções locais, documentação, arquitetura, histórico de alterações, branches e handoffs antes de alterar código. Confirme qual repositório e branch representam o TalkByte; não presuma que um nome antigo seja o correto. — Evidência: HANDOFF.md, CLAUDE.md, git log; branch claude/lgpd-fase1 a partir de origin/main
- [x] Faça inventário das funcionalidades existentes e identifique o que está implementado, parcial, ausente, não aplicável ou não verificável. — Evidência: compliance/LGPD_MATRIZ.md (este inventário)
- [x] Preserve funcionalidades, identidade visual da CEZBYTE, design, dados, contratos de API e compatibilidade existentes. Não reescreva o produto sem necessidade. — Evidência: migração 1039 aditiva; nenhuma rota ou contrato existente removido; tema e paleta preservados
- [x] Não substitua tecnologias apenas por preferência; reutilize mecanismos existentes que atendam aos requisitos. — Evidência: reuso de account-data.ts, two-factor.ts, presence.ts, identity.ts; sem dependência nova (package.json)
- [x] Não duplique funcionalidades de segurança já existentes. Corrija lacunas e fortaleça controles com evidências. — Evidência: POST /settings/sessions/revoke-others e exportação reaproveitados; central só liga
- [ ] Use agentes ou subagentes especializados em arquitetura, backend, frontend, segurança e testes quando disponíveis; coordene alterações para evitar conflitos. Compartilhe apenas o contexto mínimo necessário e não envie segredos a fornecedores.
- [x] Trabalhe em branch isolada, com commits pequenos e rastreáveis. Preserve alterações do usuário. Não faça merge, deploy em produção, exclusão irreversível de dados reais ou publicação de documentos jurídicos sem autorização apropriada. — Evidência: branch claude/lgpd-fase1, commits pequenos; sem merge, deploy nem documento jurídico publicado
- [x] Nunca insira senhas, tokens, chaves privadas, dados pessoais reais ou arquivos `.env` no Git, prompts, logs ou relatórios. Use dados sintéticos. — Evidência: contas e e-mails sintéticos (@example.test) nos testes; bash scripts/security/gitleaks.sh (resultado no PR)
- [x] Não invente dados cadastrais da CEZBYTE, CNPJ, endereço, responsável, fornecedor, localização de servidores, políticas de terceiros ou certificações. Registre lacunas que dependem do responsável. — Evidência: minutas em compliance/legal/ com PENDENTE_DE_VALIDACAO; nenhum CNPJ, endereço, responsável ou fornecedor inventado
- [x] Não alegue que o TalkByte está integralmente em conformidade sem avaliação jurídica e validação operacional. Não declare testes executados se não foram realmente executados. — Evidência: nenhuma alegação de conformidade nesta matriz; resultados dos testes no PR
- [x] Não simule controles apenas no frontend: implemente autorização, restrições, revogação e validações no backend e na infraestrutura pertinente. — Evidência: privacy.ts trava sessão no banco e testes negativos em tests/privacy.test.ts
- [x] Mantenha documentação, testes e handoff atualizados a cada etapa. Se não puder concluir, registre exatamente o que falta e como continuar. — Evidência: HANDOFF.md, docs/MASTER_PLAN.md, CHANGELOG.md, docs/POSTGRES_COMPATIBILITY.md atualizados
- [x] Proteções essenciais e exercício de direitos não devem ser exclusivos do plano Pro. Recursos administrativos empresariais adicionais podem ser diferenciados, sem restringir direitos legais. — Evidência: nenhuma verificação de plano no código; central e canal público gratuitos (apps/web/src/privacy.ts)

### Classificação

- **P0 — Crítico:** bloqueador de lançamento quando aplicável ou risco inaceitável.
- **P1 — Importante:** redução de risco e maturidade operacional; pode ser P0 dependendo do contexto.
- **P2 — Avançado:** evolução e preparação empresarial.

Prioridade técnica não equivale automaticamente a obrigação legal. Classifique cada item como `LEGAL_APLICÁVEL`, `LEGAL_CONDICIONAL`, `RECOMENDAÇÃO_TÉCNICA` ou `EVOLUÇÃO` e registre justificativa.

## 1. Documentação jurídica e transparência — P0

- [ ] Política de Privacidade clara, acessível e coerente com o funcionamento real.
- [ ] Termos de Uso e política de uso aceitável.
- [ ] Política de segurança da informação. — Situação: PARCIAL; minuta compliance/security/POLITICA_SI.md (controles em vigor, correção por gravidade, responsabilidades; PENDENTE_DE_VALIDACAO); tests/supply-chain.test.ts; pendência: dono aprova a política e designa o responsável de segurança
- [ ] Política de retenção e exclusão de dados.
- [ ] Política de cookies e tecnologias similares, quando aplicável.
- [ ] Política de integrações e compartilhamento com serviços externos.
- [ ] Termos específicos para Remote Control e agentes de SI, quando úteis. — Situação: PARCIAL; minuta compliance/legal/REMOTE_CONTROL_TERMS.md (aprovação local, sem sessão não assistida, proibição de gravação oculta; PENDENTE_DE_VALIDACAO); tests/supply-chain.test.ts; pendência: jurídico valida e publica pelo mecanismo legal_document
- [ ] Contrato ou aditivo de tratamento de dados (DPA) para clientes empresariais, conforme o papel das partes. — PENDENTE_DE_VALIDACAO: dependem do papel real e dos clientes Falta: jurídico e comercial
- [ ] Registro das operações de tratamento (ROPA), com inventário de finalidades e bases legais.
- [ ] Identificação de controlador, operadores e suboperadores por operação; a CEZBYTE pode ter papéis distintos em diferentes fluxos. — PENDENTE_DE_VALIDACAO: papéis por fluxo (controlador na conta pessoal; operador em workspace) descritos na central; designação formal pendente Falta: jurídico
- [ ] Canal oficial de privacidade e atendimento ao titular.
- [ ] Avaliar obrigação de indicar encarregado e divulgar seus contatos conforme as regras vigentes; documentar eventual dispensa aplicável. — PENDENTE_DE_VALIDACAO: TALKBYTE_PRIVACY_OFFICERS define responsáveis internos; encarregado e dispensa não decididos Falta: dono e jurídico
- [ ] Histórico de versões, vigência, alterações relevantes e evidências de aceite quando pertinente.
- [ ] Informar dados coletados, finalidade, duração, compartilhamento, direitos, contato e transferências internacionais, quando aplicável.
- [x] Usar marcadores explícitos `PENDENTE_DE_VALIDACAO` em minutas que dependam de informações reais. Não publicar placeholders. — Evidência: compliance/legal/*.md e compliance/lgpd/*.md usam PENDENTE_DE_VALIDACAO; central mostra "Documentos em validação jurídica"

Nem todas as políticas precisam ser documentos separados por força de lei. Organize-as da forma mais adequada, sem duplicação e com consistência entre texto e código.

## 2. Central de privacidade dentro do aplicativo — P0

Criar ou evoluir `Configurações > Privacidade e segurança`, respeitando o design atual do TalkByte.

- [x] Meus dados pessoais: consulta, confirmação do tratamento e correção. — Evidência: privacy.ts overview(); POST /settings/privacy/correct; tests/privacy.test.ts (isolamento); e-mail se corrige por solicitação
- [x] Exportar meus dados: cópia segura, formato estruturado quando apropriado e controle de escopo. — Evidência: account-data.ts exportChunks (agora com consent_history, privacy_requests, legal_acceptances); tests/account-data.test.ts, tests/account-security.test.ts
- [x] Preferências de privacidade: autorizações opcionais e revogação. — Evidência: privacy.ts setPreference; POST /settings/privacy/preference; tests/privacy.test.ts
- [ ] Agentes de SI: controle de compartilhamento e permissões.
- [x] Dispositivos conectados: identificação e revogação de sessões. — Evidência: privacy.ts listSessions/revokeSession (session.public_id, last_seen_at, device_label); tests/privacy.test.ts
- [x] Histórico de consentimentos e preferências. — Evidência: tabela consent_record imutável por gatilho; tests/privacy.test.ts (UPDATE e DELETE recusados)
- [ ] Documentos legais vigentes e histórico relevante. — PENDENTE_DE_VALIDACAO: mecanismo pronto (legal_document); nenhuma versão aprovada; app exibe "Documentos em validação jurídica" Falta: aprovação jurídica e carga da versão
- [x] Solicitações LGPD: canal gratuito, protocolo, acompanhamento e resposta. — Evidência: privacy_request com protocolo, prazo 15 dias, trilha; tests/privacy.test.ts
- [ ] Exclusão da conta e dos dados elegíveis, com explicação de exceções legais e tratamento de dados de terceiros. — Situação: PARCIAL; PR lgpd-lacunas: a zona de perigo lista o que é apagado, anonimizado e o que permanece, com o motivo (deletion-outcomes.ts; tests/lgpd-lacunas.test.ts); pendência: jurídico valida exceções (art. 16) e prazos
- [x] Anonimização, bloqueio ou eliminação de dados desnecessários, excessivos ou tratados irregularmente, nas hipóteses legais. — Evidência: bloqueio reversível por responsável de privacidade (apps/web/src/privacy.ts setProcessingBlock, migração 1040); eliminação e anonimização pela exclusão da conta (apps/web/src/account-data.ts); tests/data-block.test.ts; PR claude/lgpd-fase2
- [ ] Portabilidade conforme regulamentação aplicável e respeito a segredos comerciais e industriais. — Situação: PARCIAL; PR lgpd-lacunas: exportação com modo de portabilidade (só o que a pessoa forneceu), escolha de partes e manifesto de seções incluídas e omitidas (account-data.ts exportPlan; tests/lgpd-lacunas.test.ts); pendência: jurídico confirma o alcance conforme a regulamentação da ANPD e segredos comerciais
- [ ] Informações sobre compartilhamento, recusa de consentimento e consequências, oposição quando cabível, revisão de decisões exclusivamente automatizadas e demais direitos pertinentes.
- [ ] Verificação proporcional da identidade e poderes de representantes; evitar coleta excessiva de documentos. — Situação: PARCIAL; PR lgpd-lacunas: fluxo de representantes sem coleta de documentos na central e no canal público (representatives.ts; tests/lgpd-lacunas.test.ts); pendência: jurídico define como comprovar o vínculo de representação
- [x] Diferenciar solicitações da conta pessoal e dados processados por instrução de clientes empresariais. Encaminhar ao controlador responsável quando aplicável. — Evidência: campo "Sobre quais dados" em /settings/privacy; scope=workspace liga ao workspace; dono responde (privacy.ts decideRequest); tests/privacy.test.ts
- [x] Workflow administrativo com prazos, responsável, trilha de auditoria, resposta fundamentada e escalonamento. Para confirmação/acesso, observar resposta simplificada imediata ou declaração completa em até 15 dias conforme art. 19, considerando regras específicas aplicáveis. — Evidência: fila TALKBYTE_PRIVACY_OFFICERS, responsável, prazo, vencimento, escalonamento, resposta fundamentada e privacy_request_event; tests/privacy.test.ts
- [x] Exportações com reautenticação, links de curta duração, escopo autorizado e proteção dos dados de outras pessoas. — Evidência: POST /settings/export: senha, 2FA se ativa, 3 por hora, no-store; sem link persistente; tests/account-data.test.ts
- [x] Testar todos os fluxos ponta a ponta, inclusive solicitações sem login por canal alternativo. — Evidência: tests/privacy.test.ts (HTTP, incluindo canal sem login) e tests/browser/privacy.py

## 3. Segurança das contas — P0

- [x] Autenticação de dois fatores (MFA/2FA); exigir para acessos privilegiados e avaliar exigência para Remote Control. — Evidência: 2FA no login (PR #103) e 2FA confirmada exigida de responsáveis de privacidade e moderadores (apps/web/src/privileged.ts); Remote Control avaliado e decisão documentada em docs/SECURITY_AUDIT.md; tests/data-block.test.ts, tests/login-two-factor.test.ts; PR claude/lgpd-fase2 Passkey como fator forte de responsáveis e moderadores, com sessão aberta por fator forte (migração 1053, tests/officer-passkey.test.ts; PR claude/officer-passkey).
- [x] Suporte a Passkeys/WebAuthn quando compatível. — Evidência: apps/web/src/webauthn.ts e passkeys.ts (sem dependência nova), migração 1047, scripts do cliente em apps/web/public/passkey.js; tests/webauthn.test.ts, tests/passkeys.test.ts, tests/fase6-postgres.test.ts e tests/browser/lgpd6.py; PR da fase 6 (claude/lgpd-fase6). Indisponível no app desktop e em endereço IP (limite do WebAuthn, mensagem na tela) Passkey também vale no lugar do aplicativo autenticador nos acessos privilegiados (migração 1053; PR claude/officer-passkey).
- [x] Hash de senhas com Argon2id ou alternativa robusta, nunca armazenamento em texto puro. — Evidência: apps/web/src/auth.ts:6 scrypt com sal; hash de tokens de sessão
- [ ] Verificação de e-mail e recuperação segura de conta.
- [ ] Proteção contra força bruta, credential stuffing e enumeração de usuários.
- [ ] Rate limiting e limitação de tentativas sem facilitar bloqueio abusivo de contas.
- [x] Expiração, rotação e revogação de sessões e tokens. — Evidência: apps/web/src/session-rotation.ts (migração 1050): rotação a cada 6 h e após troca de senha ou 2FA, janela de 30 s, detecção de reutilização que encerra a família; sessão de 24 h e limpeza em session-cleanup.ts; tests/fase7.test.ts
- [ ] Encerramento remoto de sessões e histórico de dispositivos.
- [x] Alertas de acessos suspeitos e alterações críticas. — Evidência: apps/web/src/security-alerts.ts e security-alert-views.ts (migração 1051), alertas dentro do app sem e-mail, faixa até marcar como visto e "Não fui eu"; tests/fase7.test.ts e tests/emergency.test.ts
- [x] Proteção contra roubo e reutilização de tokens; cookies seguros quando aplicável. — Evidência: sessionCookie HttpOnly, SameSite=Lax, __Host- e Secure em https; tests/security-headers.test.ts
- [x] Reautenticação para ações críticas: exportação, exclusão, alteração de credenciais e acesso remoto privilegiado. — Evidência: senha atual exigida em exportar, excluir, trocar senha, ativar 2FA; código da 2FA quando ativa; tests/account-security.test.ts; trocar senha ou desativar 2FA apaga dispositivos lembrados (tests/login-two-factor.test.ts)

## 4. Segurança do banco de dados — P0

- [ ] Criptografia em repouso e TLS em trânsito.
- [ ] Criptografia adicional para campos confidenciais conforme modelo de ameaças.
- [ ] Isolamento multitenant, inclusive em banco, cache, storage, filas, busca, eventos e jobs.
- [ ] Row-Level Security (RLS) quando apropriado, sem substituir autorização de aplicação. — Evidência parcial (não marcado): scripts/setup/scoped-rls.sql, apps/web/src/row-security.ts e tests/holder-rls.test.ts (5 testes passaram em PostgreSQL 16 descartável); RLS opcional e desligada por padrão; falta validar em PostgreSQL de produção e cobrir escritas de edição e exclusão. Ver docs/LGPD_FASE8.md
- [x] RBAC e princípio do menor privilégio, com validação no servidor. — Evidência: auth.ts permits(); papéis owner/administrator/member/guest; tests/workspace.test.ts
- [x] Proteção contra SQL Injection e outras injeções. — Evidência: SQL parametrizado; regra talkbyte-no-interpolated-sql (security/scanners/semgrep.yml) no CI
- [ ] Backups criptografados, testes reais de restauração e controle de acesso.
- [ ] Gestão e rotação de chaves, segregadas dos dados.
- [ ] Separação de desenvolvimento, testes e produção.
- [x] Dados sintéticos em testes; vedar cópias indiscriminadas de dados reais. — Evidência: CLAUDE.md e AGENTS.md vedam dados reais; scripts/security/private_file_guard.py; testes sintéticos
- [x] Exclusão segura, controle de retenção e prevenção de ressurgimento de dados apagados após restauração. — Evidência: apps/web/src/lifecycle.ts (registro de exclusões e reaplicação), apps/web/src/retention.ts; tests/lifecycle-postgres.test.ts (pg_dump e pg_restore reais), tests/retention.test.ts; PR claude/lgpd-fase2
- [ ] Auditoria de acessos administrativos e contas de serviço.
- [x] Testes negativos de acesso entre organizações e objetos de outros usuários. — Evidência: tests/workspace.test.ts, tests/account-data.test.ts, tests/communities.test.ts, tests/privacy.test.ts (contas e workspaces alheios)

## 5. Privacidade de mensagens, canais e comunidades — P0

- [x] Mensagens privadas protegidas contra acesso indevido. — Evidência: direct_access exige participantes; tests/workspace.test.ts "mensagens diretas são privadas"
- [x] Permissões por canal, comunidade, organização, usuário e convidado. — Evidência: permits() e checagem por sala; tests/workspace.test.ts, communities.test.ts
- [ ] Controle de anexos, downloads e links temporários para arquivos privados.
- [ ] Exclusão e retenção de mensagens conforme finalidade, regras da organização e direitos aplicáveis.
- [x] Proteção do conteúdo em notificações, previews, busca, índices, caches e logs. — Evidência: PR lgpd-lacunas: cache do PWA só com página offline e CSS públicos, notificação do navegador com título fixo, Cache-Control no-store em toda resposta (tests/lgpd-lacunas.test.ts); logs sem conteúdo (tests/log-masking.test.ts); busca e índices (tests/message-search.test.ts). Logs da hospedagem real dependem da infraestrutura (LGPD-065)
- [x] Restringir acesso administrativo às conversas; acesso excepcional justificado, autorizado e auditado. — Evidência: tests/no-admin-conversation-access.test.ts; aviso na central de privacidade (apps/web/src/privacy-views.ts); PR da fase 3 (claude/lgpd-fase3)
- [ ] Proibir leitura indiscriminada de mensagens pela CEZBYTE.
- [x] Avaliar criptografia ponta a ponta para modalidades compatíveis; documentar impactos em busca, moderação, recuperação e integrações de SI. Não afirmar E2EE se o servidor ou fornecedor puder ler o conteúdo. — Evidência: compliance/security/E2EE_ESTUDO.md (estudo de impacto em busca, moderação, recuperação, integrações e controlador empresarial; recomenda só DMs opcionais); nenhum texto afirma E2EE. Falta: decisão do dono, protocolo e revisão criptográfica externa, texto jurídico.
- [ ] Informar claramente os limites de privacidade em ambientes empresariais e quais acessos administradores podem exercer.
- [x] Validar permissões também em WebSocket/SSE, notificações, reconexões e sincronização offline. — Evidência: SSE revalida acesso (tests/live-hub.test.ts); PR lgpd-lacunas: o modo offline do PWA não guarda conteúdo autenticado (tests/lgpd-lacunas.test.ts)
- [x] Analisar links externos, mídia e feeds, incluindo RSS e integrações sociais quando existentes, para evitar rastreamento e vazamento indevido. — Evidência: RSS/Atom por importação manual e só http/https sem credenciais na URL (feed.ts); links externos do Feed com rel noreferrer noopener e Referrer-Policy same-origin (tests/lgpd-lacunas.test.ts); sem integrações sociais nem mídia externa

## 6. Segurança do Remote Control — P0

Tratar esta funcionalidade como superfície de alto risco. A autorização de acesso a um dispositivo é distinta da escolha de base legal para tratamento dos dados pessoais envolvidos.

- [x] Autorização explícita, informada e vinculada à sessão ou política de acesso definida legitimamente. — Evidência: aprovação local explícita e concessão de uso único (docs/REMOTE_PROTOCOL.md; tests/workspace.test.ts)
- [x] Pareamento seguro e identificação de dispositivos e controlador. — Evidência: pareamento de uso único e dispositivo identificado (tests/bridge-audit.test.ts)
- [ ] Indicador visível de sessão ativa, incluindo sessões não assistidas quando aplicável.
- [x] Botão de interrupção imediata e revogação efetiva no servidor e agente local. — Evidência: cancelar e revogar no servidor e no Bridge (tests/workspace.test.ts "geração remota ... cancela e revoga")
- [ ] Permissões granulares para cada agente, subagente e dispositivo.
- [ ] Restrições a diretórios, terminal, transferência de arquivos e área de transferência.
- [ ] Bloqueio de credenciais, cofres, segredos e diretórios sensíveis por padrão, quando tecnicamente possível.
- [x] Autorizações temporárias, expiração, nonce e proteção contra replay. — Evidência: concessão curta, hash consumido uma vez, replay recusado (tests/bridge-audit.test.ts, tests/workspace.test.ts)
- [x] Registro de eventos e operações relevantes, sem capturar conteúdo indiscriminadamente. — Evidência: auditoria durável sem conteúdo (tests/workspace.test.ts "auditoria sobrevive ... sem persistir conteúdo")
- [x] Modos somente leitura e execução restrita. — Evidência: v2 só gera texto, sem escrita em disco nem execução
- [ ] Proibir gravação oculta, vigilância clandestina e acesso não autorizado.
- [x] Limitar privilégios administrativos; não executar tudo como administrador/root. — Evidência: PR lgpd-lacunas: o doctor do Bridge informa privilege (elevated, normal, unknown) e pair e start avisam quando o processo é root ou administrador (apps/bridge/privilege.mjs; tests/supply-chain.test.ts)
- [ ] Confirmação reforçada para ações destrutivas e elevação de privilégios.
- [ ] Sessões não assistidas, se existentes, desativadas por padrão até configuração consciente, com política de organização, escopo, revogação e trilha de auditoria.
- [ ] Verificação de integridade, assinatura e atualização segura do bridge/agente local quando aplicável.
- [x] Falhar de forma segura em caso de expiração, perda de conexão ou revogação; evitar comandos antigos após reconexão. — Evidência: falha de rede, JSON inválido ou perda de autorização impedem o envio (docs/REMOTE_PROTOCOL.md; tests/agent-lease.test.ts)
- [ ] Testar tentativa de controle por outro tenant, escalonamento de privilégio, replay, revogação durante sessão, transferência não autorizada e perda de conectividade.

## 7. Governança das integrações de SI — P0

Aplicar a Claude, Codex, Gemini e outros fornecedores somente quando de fato integrados ao produto.

- [ ] Inventariar fornecedores, modelos, APIs, agentes locais e remotos, dados enviados e finalidade.
- [ ] Informar usuários sobre fornecedores externos, categorias de dados compartilhados e retenção.
- [x] Conexão e desconexão individuais, revogando credenciais e sessões associadas. — Evidência: revogar dispositivo invalida credencial (tests/workspace.test.ts)
- [ ] Tokens criptografados e chaves protegidas; jamais inserir chaves de serviço no frontend.
- [x] Detectar e evitar envio de credenciais, dados pessoais desnecessários e segredos em arquivos ou mensagens. — Evidência: PR lgpd-lacunas: apps/web/src/secret-scan.ts bloqueia no servidor o envio de texto com credenciais (chaves, tokens, senhas, JWT, URL com senha) a um agente em /agent/start; sem leitura de arquivos pelo agente (tests/lgpd-lacunas.test.ts)
- [x] Minimizar e mascarar dados quando possível, diferenciando pseudonimização de anonimização. — Evidência: PR lgpd-lacunas: CPF, CNPJ, cartão (Luhn), e-mail e telefone são mascarados por padrão antes do envio, com opção explícita de enviar sem máscara; a tela explica que mascarar o trecho não anonimiza o texto inteiro (secret-scan.ts; tests/lgpd-lacunas.test.ts)
- [ ] Bloquear compartilhamento automático de arquivos confidenciais sem autorização e finalidade adequada.
- [x] Restringir diretórios, ferramentas e operações de agentes e subagentes; proibir ampliação autônoma de permissões. — Evidência: ferramentas e execução arbitrária desabilitadas (docs/PROVIDER_CAPABILITIES.md)
- [ ] Proteger contra prompt injection, execução indevida de ferramentas e exfiltração.
- [ ] Isolar contexto, memória, embeddings, cache e histórico entre usuários e organizações.
- [ ] Não usar conteúdo de clientes para treinamento próprio por padrão; eventual uso exige análise separada de base legal, transparência e controles.
- [ ] Verificar termos, treinamento, retenção, subprocessadores e configurações de privacidade de cada fornecedor efetivamente contratado.
- [ ] Registrar transferências internacionais e mecanismos aplicáveis. — PENDENTE_DE_VALIDACAO: depende da hospedagem e dos fornecedores Falta: dono e jurídico
- [ ] Permitir desativar integrações opcionais e revogar permissões sem perder acesso aos direitos legais.
- [ ] Disponibilizar procedimento para revisão de decisões tomadas unicamente por tratamento automatizado que afetem interesses, conforme art. 20 da LGPD, quando aplicável.
- [ ] Excluir ou solicitar exclusão de dados nos fornecedores conforme contrato, capacidade técnica e obrigação aplicável; não prometer exclusão fora do controle do TalkByte.

Conectar uma conta de SI não equivale a autorização irrestrita para acessar conversas, projetos, dados pessoais ou arquivos.

## 8. Bases legais, consentimento e minimização — P0

Cada finalidade deve ter base legal adequada, avaliada separadamente. Consentimento não é universal nem substitui os outros requisitos.

| Finalidade | Base legal potencial, sujeita à validação |
|---|---|
| Cadastro e funcionamento da conta | Execução de contrato ou procedimentos preliminares quando aplicável |
| Pagamento | Execução de contrato |
| Documentos fiscais | Obrigação legal/regulatória |
| Prevenção de fraudes e segurança | Legítimo interesse ou outra hipótese adequada |
| Marketing e personalização opcionais | Consentimento ou outra base devidamente justificada, conforme o caso |
| Treinamento opcional de modelos | Avaliação específica e independente |
| Defesa em processos | Exercício regular de direitos |

- [ ] Registrar a finalidade, categoria de dados, titulares, necessidade, destinatários, base legal e retenção de cada tratamento.
- [ ] Avaliar bases próprias para dados sensíveis, conforme art. 11; não aplicar automaticamente legítimo interesse a esses dados. — PENDENTE_DE_VALIDACAO: o produto não pede dado sensível; conteúdo livre pode conter Falta: jurídico
- [ ] Quando o consentimento for a base, torná-lo livre, informado, inequívoco, específico, comprovável e revogável.
- [ ] Separar consentimentos opcionais do aceite contratual; não usar caixas opcionais pré-marcadas ou padrões manipulativos.
- [x] Registrar versão, finalidade, data e estado de cada consentimento; revogação acessível e gratuita. — Evidência: consent_record guarda finalidade, versão, concedido ou revogado, origem e data; tests/privacy.test.ts
- [ ] Não exigir consentimento para tratamentos cuja base seja outra; informar a finalidade e a base correta. — PENDENTE_DE_VALIDACAO: bases por finalidade dependem do jurídico Falta: jurídico
- [ ] Desativar cookies e rastreadores não essenciais dependentes de consentimento até escolha válida; tornar recusa tão acessível quanto aceitação.
- [ ] Documentar avaliação de legítimo interesse (LIA) quando utilizada, incluindo necessidade, equilíbrio e salvaguardas. — PENDENTE_DE_VALIDACAO: LIA não elaborada Falta: jurídico
- [ ] Coletar somente o necessário; evitar CPF, biometria, localização, contatos e outros dados sem necessidade demonstrada. — Evidência parcial: coleta de e-mail, apelido, usuário e conteúdo; a idade é só declaração, sem data de nascimento (age.ts); sem CPF, biometria nem localização.
- [x] Desativar telemetria opcional por padrão quando apropriado; impedir captura de conteúdo, senhas ou arquivos em analytics e relatórios de erro. — Evidência: sem SDK de telemetria (docs/PRIVACY.md, package.json: pglite, pg, saxes)

## 9. Painel de privacidade empresarial — P1

Criar ou evoluir `Enterprise Privacy Center` sem duplicar painéis existentes.

- [ ] Gestão de usuários, funções e permissões.
- [x] Logs de auditoria com acesso controlado. — Evidência: apps/web/src/workspace-policy.ts (workspaceTrail), /workspace-privacy, tests/workspace-policy.test.ts, PR da fase 4
- [ ] Políticas de retenção, com limites legais e contratuais.
- [ ] Permissões de agentes de SI e fornecedores permitidos.
- [ ] Acessos remotos, revogação e políticas por dispositivo.
- [ ] Gestão de integrações externas e convidados. — Evidência parcial: convidados com validade e ajuste pelo dono ou administrador (guest-expiry.ts, POST /access/guest-expiry, tests/fase5.test.ts). Falta: gestão de integrações externas (não há integrações de terceiros no produto).
- [x] Relatórios de privacidade, segurança e solicitações LGPD. — Evidência: panelReport (workspace-policy.ts), seção "Relatório do painel" e GET /workspace-privacy/report em JSON; contagens de papéis, 2FA, convites, pedidos LGPD por situação, incidentes e avisos, sem dados pessoais (tests/fase5.test.ts).
- [x] Visibilidade e tratamento de incidentes. — Evidência: incidents.ts com escopo de workspace, /workspace-privacy/incidents*, avisos da CEZBYTE com ciência (incident-notices.ts), isolamento entre workspaces e plataforma (tests/incident-scope.test.ts).
- [x] Exigir MFA conforme política de segurança. — Evidência: workspace_policy.require_two_factor, auth.ts (blocked), tests/workspace-policy.test.ts, PR da fase 4
- [x] Revogar acesso de ex-funcionários e convidados expirados. — Evidência: remoção manual invalida o acesso (tests/workspace.test.ts) e convidados vencem sozinhos: membership.expires_at, guest-expiry.ts no agendador de retenção, evento member.expire na trilha (tests/fase5.test.ts). Atraso de até o intervalo do agendador.
- [x] Exportação autorizada de dados da organização, sem acesso a outras organizações ou dados privados não autorizados. — Evidência: workspaceExportChunks, tests/workspace-policy.test.ts, PR da fase 4
- [ ] Identificação de responsáveis e canais de privacidade.
- [x] Controle explícito sobre poderes administrativos; não conceder acesso irrestrito às mensagens privadas por padrão. — Evidência: powersSection, compliance/legal/WORKSPACE_ADMIN_POLICY.md (PENDENTE_DE_VALIDACAO jurídica), tests/workspace-policy.test.ts, PR da fase 4

## 10. Retenção, exclusão e ciclo de vida dos dados — P0

| Categoria | Política inicial a validar |
|---|---|
| Dados de conta | Vigência da relação e período posterior justificado |
| Mensagens | Conforme finalidade, política legítima e obrigações aplicáveis |
| Arquivos excluídos | Meta sugerida de purga em até 30 dias, quando justificável |
| Backups rotativos | 30–90 dias, como proposta técnica |
| Logs técnicos comuns | 30–90 dias, como proposta técnica |
| Registros de acesso a aplicações sujeitos ao art. 15 do Marco Civil | 6 meses, quando aplicável |
| Registro de incidentes de segurança com dados pessoais | Mínimo de 5 anos, conforme regulamento da ANPD |
| Documentos fiscais | Prazo legal específico |
| Tokens revogados | Invalidação imediata; retenção de metadados apenas se justificada |
| Treinamento de modelos | Evitar coleta por padrão; tratamento separado se aprovado |

Os períodos técnicos sugeridos não são prazos universais da LGPD. Não transformar os registros exigidos pelo Marco Civil em obrigação de armazenar conversas, capturas de tela ou conteúdo de arquivos. Confirmar aplicabilidade e exceções antes de configurar os prazos.

- [ ] Inventário de retenção com base, finalidade, início, expiração, responsável e exceções.
- [x] Jobs de expiração e purga idempotentes, monitorados e auditáveis. — Evidência: apps/web/src/retention.ts (agendador único, trava consultiva, contagens em retention_run); tests/retention.test.ts, tests/lifecycle-postgres.test.ts; PR claude/lgpd-fase2
- [ ] Exclusão em banco, objetos, caches, índices, filas, embeddings e réplicas pertinentes.
- [ ] Fluxo de exclusão em fornecedores e backups, com regras de isolamento e expiração. — Evidência parcial: scripts/prune-backups.mjs e apps/web/src/backup-prune.ts (simulação por padrão, preserva os mais recentes, recusa pasta com o registro de exclusões; tests/backup-prune.test.ts) e procedimento em docs/PRIVACY.md. PENDENTE_DE_VALIDACAO: prazo de guarda dos backups, cópias externas e exclusão em fornecedores. Falta: dono e jurídico.
- [x] Prevenir reintrodução de dados excluídos em restaurações. — Evidência: apps/web/src/lifecycle.ts, scripts/reapply-deletions.mjs, migração 1040; tests/lifecycle-postgres.test.ts; PR claude/lgpd-fase2
- [ ] Tratar obrigações de guarda e exercício regular de direitos, com bloqueio de uso incompatível; justificar exceções.
- [ ] Testar falha parcial, repetição de jobs, restauração e corrida entre exclusão e sincronização.

## 11. Infraestrutura, GitHub e cadeia de suprimentos — P0/P1

- [x] Secret scanning e proteção contra commits de credenciais; rotacionar credenciais expostas, não apenas removê-las. — Evidência: scripts/security/gitleaks.sh, .github/workflows/quality.yml, private_file_guard.py
- [ ] Dependency scanning, SAST, DAST e scanning de containers conforme tecnologias existentes.
- [x] Arquivos `.env` ignorados e gestão centralizada/segura de segredos; exemplos sem valores reais. — Evidência: .gitignore ignora .env, chaves e bancos; docs/PRIVATE_SETUP.md
- [ ] Proteção de branches, revisão de código, permissões mínimas na CI e tokens de curta duração quando possível.
- [x] Inventário de componentes (SBOM) e atualização de dependências. — Evidência: PR lgpd-lacunas: SBOM CycloneDX gerado do package-lock com npm sbom (scripts/security/sbom.mjs, passo do CI); .github/dependabot.yml (npm e GitHub Actions); tests/supply-chain.test.ts. A ativação do Dependabot no GitHub não é verificável aqui (LGPD-147)
- [ ] Defesa contra DDoS e rate limiting.
- [x] CORS restritivo, proteção CSRF, XSS, SSRF e injeções; validação de entrada e saída. — Evidência: checagem de Origin em POST, CSP estrita, sem CORS, HTML escapado, sem busca de URL no servidor; tests/security-headers.test.ts
- [ ] Configuração segura de storage, rede, ambientes, cabeçalhos e TLS.
- [ ] Monitoramento de vulnerabilidades e política de correção por gravidade. — Situação: PARCIAL; minuta de correção por gravidade (crítica 48 horas, alta 7, média 30, baixa 90) em compliance/security/POLITICA_SI.md; CI reprova alta e crítica em npm audit; PR lgpd-lacunas; pendência: dono aprova os prazos
- [ ] Verificação de dependências e artefatos de distribuição, especialmente agente/bridge local.
- [ ] Gates de segurança e testes de regressão antes de releases.
- [x] Scans apenas em ambientes e ativos autorizados, sem envio indevido de código privado ou dados a terceiros. — Evidência: scans locais e no CI do próprio repositório, métricas desligadas (docs/SCANNERS.md)

## 12. Logs, auditoria e observabilidade — P1 (P0 para eventos críticos)

| Registrar de forma proporcional | Não registrar indiscriminadamente |
|---|---|
| Tentativas de login | Senhas |
| Alterações de permissões | Chaves de API |
| Conexões e revogações remotas | Tokens completos |
| Ações administrativas | Conversas privadas completas |
| Solicitações LGPD | Documentos pessoais desnecessários |
| Exportações e exclusões | Conteúdo confidencial de arquivos |
| Eventos de segurança | Dados financeiros completos |

- [ ] Registrar ator, ação, escopo, horário, resultado e identificador de correlação quando necessário.
- [x] Mascarar informações confidenciais e sanitizar logs contra injeções. — Evidência: tests/log-masking.test.ts (varredura estática de console.* e falhas forçadas com e-mail, senha, token e IP completo); tests/audit.test.ts; PR da fase 6 (claude/lgpd-fase6)
- [ ] Controle de acesso, integridade, retenção e proteção contra adulteração.
- [x] Evitar que ferramentas de observabilidade capturem payloads completos, screenshots ou gravações sem necessidade demonstrada. — Evidência: sem ferramenta de observabilidade com payload (docs/PRIVACY.md)
- [ ] Testar redaction de segredos e isolamento por organização.

## 13. Resposta a incidentes e vazamentos — P0

- [ ] Plano de resposta a incidentes, responsáveis e canais de escalonamento.
- [ ] Detecção, classificação, triagem, contenção, erradicação e recuperação.
- [x] Revogação emergencial de credenciais, dispositivos e integrações. — Evidência: apps/web/src/emergency.ts, scripts/emergency-revoke.mjs, migração 1049, tela /settings/privacy/emergency; tests/emergency.test.ts e tests/fase6-postgres.test.ts; PR da fase 6 (claude/lgpd-fase6). Não troca senhas
- [ ] Identificação dos dados e titulares afetados; avaliação documentada de risco ou dano relevante.
- [ ] Preservação segura e proporcional de evidências e cronologia.
- [ ] Comunicação tempestiva a clientes controladores; operador informa controlador sem demora injustificada. — Evidência parcial: o dono do workspace recebe aviso no painel e na central com mensagem da CEZBYTE e prazo de ciência de referência registrado; a ciência fica registrada (incident-notices.ts, migração 1044; tests/incident-scope.test.ts). PENDENTE_DE_VALIDACAO: prazo contratual e canal real de aviso (o sistema não envia e-mail). Falta: DPA e contatos da CEZBYTE.
- [ ] Comunicação à ANPD e aos titulares pelo controlador nas hipóteses exigidas, com informações regulamentares. — Evidência parcial: o controlador (dono do workspace) tem registro próprio com decisão de comunicar ou não, justificativa, prazo de referência e exportação (incidents.ts com escopo; tests/incident-scope.test.ts). PENDENTE_DE_VALIDACAO: conteúdo regulamentar e prazo. O envio à ANPD e aos titulares é manual.
- [ ] Modelos de comunicado, registro de decisões, relatório de investigação e ações corretivas.
- [x] Manter registro de incidentes de segurança com dados pessoais, inclusive não comunicados, por pelo menos cinco anos, ressalvadas obrigações adicionais. — Evidência: migração 1041 (apps/web/src/incident-migration.ts), tests/incidents.test.ts ('guarda de 5 anos' e 'simulação'); PR da fase 3 (claude/lgpd-fase3); prazo e obrigações adicionais PENDENTE_DE_VALIDACAO
- [x] Simular incidentes com dados fictícios e testar o playbook. — Evidência: tests/incidents.test.ts ('simulação'), compliance/security/INCIDENT_RESPONSE.md; PR da fase 3 (claude/lgpd-fase3)

A Resolução CD/ANPD nº 15/2024 estabelece, como regra geral, prazo de três dias úteis para comunicação de incidente que possa gerar risco ou dano relevante, contado conforme a regulamentação. Verificar legislação específica e eventual prazo diferenciado de pequeno porte efetivamente aplicável. Não aguardar confirmação de todos os detalhes para iniciar a avaliação. Comunicações reais devem ser conduzidas pelos responsáveis autorizados.

## 14. Fornecedores e transferências internacionais — P0

- [ ] Inventário de hospedagem, storage, autenticação, e-mail, analytics, pagamentos, SI, suporte e demais serviços que tratem dados. — PENDENTE_DE_VALIDACAO: código não usa e-mail, analytics nem pagamento; hospedagem real não definida Falta: dono informa
- [ ] Identificar países, categorias de dados, finalidade, papéis e suboperadores de cada fornecedor. — PENDENTE_DE_VALIDACAO: depende dos fornecedores reais Falta: dono informa
- [ ] Avaliação de segurança, retenção, exclusão, treinamento e tratamento de incidentes. — PENDENTE_DE_VALIDACAO: sem fornecedores Falta: ao contratar
- [ ] Contratos e DPAs compatíveis com os papéis efetivos e obrigações aplicáveis. — PENDENTE_DE_VALIDACAO: sem contratos Falta: jurídico
- [ ] Identificar transferências internacionais reais e documentar mecanismo válido, conforme art. 33 da LGPD e Resolução CD/ANPD nº 19/2024. — PENDENTE_DE_VALIDACAO: sem fluxo internacional identificado Falta: dono informa
- [ ] Verificar decisões de adequação vigentes, cláusulas-padrão ou outras hipóteses válidas, conforme o caso. — PENDENTE_DE_VALIDACAO: depende do fluxo real Falta: jurídico
- [ ] Procedimentos para revogação, exclusão, portabilidade e encerramento contratual. — PENDENTE_DE_VALIDACAO: depende dos contratos Falta: jurídico
- [ ] Reavaliar novos fornecedores antes de habilitar integrações em produção.

Servidores estrangeiros não são proibidos por si só. A adequação depende dos fluxos e mecanismos aplicáveis.

## 15. Governança da CEZBYTE — P1/P0 conforme aplicabilidade

- [ ] Privacy by Design e Privacy by Default incorporados ao desenvolvimento e às configurações. — Situação: PARCIAL; PR lgpd-lacunas: compliance/lgpd/RISCOS.md registra a privacidade por padrão de cada funcionalidade; pendência: rever presença padrão com o dono
- [ ] Inventário de dados, fluxos e operações de tratamento.
- [x] Matriz de riscos de privacidade e modelo de ameaças (especialmente Remote Control e agentes de SI). — Evidência: PR lgpd-lacunas: compliance/lgpd/RISCOS.md gerado de risks.json por scripts/privacy-risks.mjs (13 funcionalidades com privacidade por padrão, risco e mitigação), conferido contra rotas, arquivos e testes (tests/privacy-risks.test.ts); docs/THREAT_MODEL.md
- [ ] Relatório de Impacto à Proteção de Dados (RIPD) quando exigido e avaliação de sua elaboração para tratamentos de alto risco. — PENDENTE_DE_VALIDACAO: avaliação de alto risco não feita Falta: jurídico
- [ ] Procedimentos para solicitações judiciais e da ANPD, com validação de legitimidade e acesso mínimo. — Situação: PARCIAL; minuta compliance/security/PEDIDOS_JUDICIAIS_ANPD.md (validação de legitimidade, mínimo necessário, preservação e registro; PENDENTE_DE_VALIDACAO); tests/supply-chain.test.ts; pendência: jurídico valida; dono define o canal oficial
- [ ] Treinamento de colaboradores e acordos de confidencialidade.
- [ ] Revisões de segurança e privacidade periódicas.
- [ ] Política de divulgação responsável e canal de reporte de vulnerabilidades. — Situação: PARCIAL; SECURITY.md ganhou a seção de divulgação responsável (prazos e regras); PR lgpd-lacunas; pendência: definir o contato oficial (dono)
- [ ] Definir responsabilidades entre engenharia, administração, suporte, fornecedores e responsável de privacidade. — Situação: PARCIAL; tabela de responsabilidades em compliance/security/POLITICA_SI.md (PENDENTE_DE_VALIDACAO); PR lgpd-lacunas; pendência: dono aprova e designa
- [ ] Avaliar enquadramento de pequeno porte e limites das flexibilizações; não presumir dispensa automática de encarregado nem de segurança. — PENDENTE_DE_VALIDACAO: enquadramento depende dos dados da CEZBYTE Falta: jurídico
- [ ] Avaliar dados de crianças/adolescentes, melhor interesse, regras do art. 14 da LGPD e aplicabilidade do ECA Digital. Se houver restrição etária, definir e testar medidas proporcionais; não presumir que uma declaração de idade resolve todos os riscos. — Evidência parcial: cadastro exige declaração de idade mínima (TALKBYTE_MIN_AGE, padrão 18), sem data de nascimento, registrada em consent_record; contas antigas declaram no próximo login sem bloqueio (age.ts, migração 1046; tests/fase5.test.ts). PENDENTE_DE_VALIDACAO: valor da idade mínima, art. 14 e ECA Digital, conta de menor já existente, verificação proporcional. Falta: dono e jurídico.
- [ ] Revisão jurídica das políticas, bases legais, contratos, transferências e requisitos aplicáveis antes do lançamento. — PENDENTE_DE_VALIDACAO: sem revisão jurídica registrada Falta: jurídico

## 16. Padrões técnicos e certificações futuras — P2

| Referência | Objetivo |
|---|---|
| ISO/IEC 27001 | Gestão de segurança da informação |
| ISO/IEC 27701 | Gestão de privacidade |
| ISO/IEC 27017 | Controles de segurança em nuvem |
| ISO/IEC 27018 | Proteção de dados pessoais em nuvem |
| ISO/IEC 42001 | Gestão de sistemas de IA |
| SOC 2 Type II | Avaliação independente da efetividade de controles ao longo do tempo |
| OWASP ASVS | Verificação de segurança de aplicações |
| OWASP MASVS | Segurança de aplicativos móveis, quando aplicável |
| NIST Privacy Framework | Gestão de riscos de privacidade |

Utilizar como referências de maturidade, conforme versões vigentes e relevância. Não alegar certificação ou auditoria independente sem comprovação. Nenhuma dessas certificações garante conformidade integral com a LGPD.

## 17. Riscos jurídicos e consequências

O art. 52 da LGPD prevê sanções administrativas, conforme aplicabilidade, incluindo advertência, multas, publicização da infração, bloqueio ou eliminação de dados e suspensão ou proibição de tratamento. A multa simples pode atingir 2% do faturamento da pessoa jurídica privada, grupo ou conglomerado no Brasil, nos termos da lei, limitada a R$ 50 milhões por infração. Também podem existir responsabilidades civis e contratuais, inclusive indenizações, conforme circunstâncias.

O objetivo deste programa é reduzir riscos e demonstrar medidas efetivas, não eliminar toda possibilidade de responsabilização. Termos de uso não substituem controles técnicos, não afastam automaticamente deveres legais e não devem tentar excluir direitos indisponíveis.

## 18. Estrutura de documentação sugerida

Adapte à organização real do repositório. Reutilize arquivos existentes equivalentes e não crie estruturas paralelas sem necessidade. Evidências sensíveis, informações cadastrais privadas, registros de incidentes e inventários com dados reais devem ficar em local restrito, nunca em repositório público.

```text
TalkByte/
├── compliance/
│   ├── lgpd/
│   │   ├── DATA_INVENTORY.md
│   │   ├── LEGAL_BASES.md
│   │   ├── ROPA.md
│   │   ├── RIPD.md
│   │   └── DATA_RETENTION.md
│   ├── legal/
│   │   ├── PRIVACY_POLICY.md
│   │   ├── TERMS_OF_SERVICE.md
│   │   ├── REMOTE_CONTROL_TERMS.md
│   │   └── DPA.md
│   ├── security/
│   │   ├── SECURITY_POLICY.md
│   │   ├── INCIDENT_RESPONSE.md
│   │   ├── THREAT_MODEL.md
│   │   └── ACCESS_CONTROL.md
│   ├── providers/
│   │   ├── SUBPROCESSORS.md
│   │   └── INTERNATIONAL_TRANSFERS.md
│   └── audits/
│       ├── LGPD_CHECKLIST.md
│       └── COMPLIANCE_GAP_REPORT.md
└── tests/
    └── compliance/
        ├── data_isolation/
        ├── data_deletion/
        ├── data_export/
        ├── remote_control/
        ├── agent_permissions/
        └── consent_management/
```

## 19. Plano de execução e continuidade

1. **Diagnóstico e baseline:** identificar arquitetura, serviços, dados, fornecedores, controles existentes, testes atuais e riscos. Executar testes existentes quando o ambiente permitir.
2. **Privacy & Compliance Core:** inventário, papéis, bases legais, documentação e mapa de fluxo de dados.
3. **Security Core:** corrigir vulnerabilidades críticas, autenticação, segredos, isolamento multitenant e autorização. Não adiar vulnerabilidades críticas até o fim.
4. **Privacy Center:** implementar direitos dos titulares, preferências, transparência e atendimento.
5. **Remote Control Security:** autorização, escopo, revogação, bridge e testes de abuso.
6. **SI Governance:** permissões, contexto, dados compartilhados, fornecedores e proteção contra exfiltração.
7. **Data Lifecycle:** retenção, exclusão, exportação, backups e propagação de revogações.
8. **Enterprise Compliance:** governança, administração empresarial, fornecedores e incidentes.
9. **Compliance Testing:** testes unitários, integração, E2E, regressão, análise de segurança e revisão documental.
10. **Release gate e handoff:** entregar relatório de evidências, riscos residuais e dependências humanas; não liberar lançamento sem resolver bloqueadores aplicáveis.

A ordem pode ser adaptada a dependências reais e criticidade. Não iniciar um projeto novo nem repetir etapas comprovadamente concluídas.

### Matriz de rastreabilidade obrigatória

Crie e mantenha uma matriz semelhante a esta, preenchida com evidências reais:

| ID | Requisito | Classificação | Prioridade | Estado | Evidência (arquivo/teste) | Próxima ação |
|---|---|---|---|---|---|---|
| LGPD-001 | Isolamento multitenant | RECOMENDAÇÃO_TÉCNICA / suporte à obrigação de segurança | P0 | A verificar | A verificar | Auditar autorização e persistência |
| LGPD-002 | Atendimento ao titular | LEGAL_APLICÁVEL, conforme operação | P0 | A verificar | A verificar | Identificar fluxo atual |

Estados permitidos: `IMPLEMENTADO_E_VERIFICADO`, `PARCIAL`, `AUSENTE`, `NÃO_APLICÁVEL_JUSTIFICADO`, `BLOQUEADO`, `PENDENTE_DE_VALIDACAO_JURIDICA`, `NÃO_VERIFICADO`. Não use porcentagem de conformidade jurídica baseada apenas em quantidade de tarefas.

### Critérios mínimos de aceite

- [ ] Nenhum acesso indevido comprovado entre usuários ou organizações nos testes executados.
- [ ] Revogação de sessão, token e acesso remoto efetiva também no backend/agente local.
- [ ] Exportação e exclusão com identidade, escopo, prazos, tratamento de exceções e trilha de auditoria.
- [ ] Nenhum segredo ou dado pessoal indevido em logs, repositório ou artefatos testados.
- [ ] Permissões de SI e Remote Control validadas no servidor, com testes negativos e falhas seguras.
- [ ] Consentimentos, quando utilizados, revogáveis e rastreáveis, sem opções manipulativas.
- [x] Retenção e backups testados e documentados, inclusive restauração após exclusão. — Evidência: retenção (retention.ts, tests/retention.test.ts, tests/workspace-policy-postgres.test.ts), expurgo de backups (tests/backup-prune.test.ts, scripts/prune-backups.mjs) e restauração após exclusão com pg_dump e pg_restore reais (tests/lifecycle-postgres.test.ts, tests/postgres-restore-drill.test.ts), documentados em docs/PRIVACY.md e docs/POSTGRES_COMPATIBILITY.md. Rotina real de backup e prazo definitivo seguem PENDENTE_DE_VALIDACAO.
- [x] Testes existentes sem regressões introduzidas; falhas preexistentes registradas separadamente. — Evidência: ver resultados da suíte no PR; nenhuma falha nova
- [ ] Políticas coerentes com comportamento real, sem promessas não implementadas.
- [ ] Incidentes, fornecedores, transferências, papéis e bases legais avaliados e registrados.
- [ ] Nenhuma vulnerabilidade crítica conhecida e não resolvida aceita silenciosamente; documentar e escalar riscos.
- [ ] Pendências jurídicas e operacionais tratadas ou explicitamente marcadas como bloqueadoras quando aplicável. — PENDENTE_DE_VALIDACAO: lista de pendências em compliance/LGPD_MATRIZ.md Falta: dono e jurídico

### Relatório final obrigatório ao responsável pela CEZBYTE

Entregue:

1. Resumo executivo e principais riscos encontrados.
2. Arquitetura e fluxos de dados identificados, sem expor segredos.
3. Matriz completa de requisitos e evidências.
4. Alterações realizadas por módulo e justificativas.
5. Arquivos, commits, branches e migrações relevantes.
6. Comandos de teste executados, resultados e testes não executados com motivo.
7. Vulnerabilidades corrigidas e riscos residuais.
8. Minutas jurídicas e itens pendentes de validação humana.
9. Bloqueadores do lançamento comercial e próximos passos priorizados.
10. Handoff para Claude Duet, Codex ou outro agente continuar sem repetir trabalho.

**Comece pelo diagnóstico do repositório e, em seguida, implemente as melhorias verificáveis dentro das permissões e do ambiente disponíveis. Não entregue somente uma análise genérica. Não faça declarações falsas de conformidade, certificação ou conclusão.**

---

## 20. Referências oficiais e validação jurídica

- Lei nº 13.709/2018 — LGPD, texto compilado: https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm
- Lei nº 12.965/2014 — Marco Civil da Internet, especialmente art. 15: https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2014/lei/l12965.htm
- Regulamentações oficiais da ANPD (consultar versões vigentes, incluindo incidentes, pequeno porte e atuação do encarregado): https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd
- Resolução CD/ANPD nº 2/2022 — agentes de tratamento de pequeno porte: https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/resolucao-cd-anpd-no-2-de-27-de-janeiro-de-2022
- ANPD — comunicação de incidentes de segurança (Resolução nº 15/2024): https://www.gov.br/anpd/pt-br/anpd/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis
- ANPD — registro de incidentes e regulamento: https://www.gov.br/anpd/pt-br/assuntos/noticias/anpd-aprova-o-regulamento-de-comunicacao-de-incidente-de-seguranca
- Resolução CD/ANPD nº 19/2024 — transferências internacionais: https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/resolucao-cd-anpd-no-19-de-23-de-agosto-de-2024
- Guia de segurança da informação para agentes de pequeno porte: https://www.gov.br/anpd/pt-br/centrais-de-conteudo/materiais-educativos-e-publicacoes/guia-orientativo-sobre-seguranca-da-informacao-para-agentes-de-tratamento-de-pequeno-porte

**Limitações:** roteiro elaborado com base nas funcionalidades descritas para o TalkByte, sem inspeção do código atual, infraestrutura, contratos ou operações reais da CEZBYTE. Não constitui auditoria concluída. Verifique alterações legislativas e regulamentares, inclusive as ocorridas em 2026, e obtenha revisão de profissional especializado em proteção de dados antes da comercialização.
