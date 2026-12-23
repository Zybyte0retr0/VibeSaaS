# >_TalkByte · Plano mestre

Versão 1 · 13/12/2026 · rascunho para aprovação do dono

Este é o plano de tudo o que falta para o TalkByte ficar pronto. Ele substitui a tabela "Próximas partes" do HANDOFF.md como fonte de verdade da ordem de trabalho. O [PRODUCT_SPEC](PRODUCT_SPEC.md) continua valendo para os critérios de produto, e o [WORKSPACES_PLAN](WORKSPACES_PLAN.md) continua valendo para os detalhes da Parte C. Onde este plano e um documento antigo discordarem, vale este plano. Onde o código e qualquer documento discordarem, vale o código.

Cada etapa da seção 8 traz arquivos, dados, telas, testes e critério de pronto. A seção 9 traz um prompt pronto para cada etapa, para o Codex ou o Claude Code.

---

> **Tetos por conta (`claude/caps-batch`).** Convites, canais, importações do Feed, auditoria de comunidade e sessões do Bridge têm teto com 429 (tabela em [SECURITY_AUDIT](SECURITY_AUDIT.md#tetos-de-recursos-por-conta--claudecaps-batch)); migração 1029 (índice de `community_action`); `setBlock` exige membro ativo; N3/N5 do Bridge.
>
> **Auditoria de erros (14/12/2026).** Antes de novos recursos, a fila de correções conferidas está em [HANDOFF](../HANDOFF.md#próximas-correções-auditoria-14122026): auditoria do Bridge, lease de instância para jobs, limite de login atrás de proxy, restauração PostgreSQL (resolvida: ensaio de dump/restauração e carga em `scripts/postgres-restore-drill.mjs`), TLS do Feed e scanners, nessa ordem.

## 0. Onde estamos hoje

| Parte | Estado | Onde |
| --- | --- | --- |
| Várias abas e Bridge contínuo | **Feito em `claude/abas-e-bridge-continuo`.** Um fluxo ao vivo por navegador e Bridge atendendo em sequência, com aprovação a cada mensagem. Falta Windows, celular e modelo real; #132/#133 ainda precisam adotar o laço | `docs/REMOTE_PROTOCOL.md` |
| Base (canais, convites, mensagens diretas, threads, Feed RSS/Atom, Bridge, Remote Control com Ollama) | Pronta e testada, com correções de concorrência CRITICAL-01, 09, 10, 13 e 14 | PRs #19 a #46 |
| Desktop Windows e Linux (Electron, NSIS, DEB, AppImage) | Preview 7 em rascunho. Instalação nativa no Windows ainda não testada | PR #46 |
| Compatibilidade Windows e Node 26 | `npm test` no Windows tinha 3 falhas de teste (caminho `\\` e token DPAPI), corrigidas; testes rodam sem flags experimentais no Node 24 e 26. Falta o dono repetir no Windows | `claude/windows-compat` |
| Electron sólido no Windows | Bridge usa 127.0.0.1, `main.ts` sem APPDATA, DPAPI com erro claro, margem dos títulos da thread e roteiro `-Fumaca` (Linux passou; falta o dono rodar no Windows) | `claude/electron-solid` |
| A · IAs e avisos | **Parcial.** Registro de adaptadores existe, Ollama, Claude Code e Codex executam (os dois últimos nos rascunhos #132 e #133, só com binário simulado). Avisos de limite persistentes (1068), sem fonte real de cota | `apps/bridge/adapters`, `agent-notices.ts` |
| B · Identidade | **Feita.** Nome de usuário único, apelido com filtro, código de 11 caracteres, busca privada, migrações 1006 e 1007 | PR #48 (`0b33429`) |
| C · Workspaces | **Em andamento.** Dados (migração 1008) e acesso (papéis, convites, revogação e fechamento de SSE) prontos. Falta a interface | PR #49 (`deaf531`, `5fbc2cc`) |
| D, E, F, G | Não iniciadas | — |
| Dashboard inicial | **Parte normal feita (1022), parte GitHub em seguida.** Tela inicial escolhida por conta em Configurações (Workspace, Dashboard, Dashboard GitHub). Painel com não lidas, menções, comunidades e Feed em alta. Depende do dono para o painel GitHub: criar uma OAuth App gratuita no GitHub com **Device Flow habilitado** e definir `TALKBYTE_GITHUB_CLIENT_ID` no servidor | `claude/dashboard` |
| Cabeçalhos e chips | **Feito.** Chips de escolha sem quebra no meio da palavra (perfil de dev, skills) e CSP, Permissions-Policy, COOP, CORP e cookie `__Host-` em https | `claude/chips-headers`, `docs/SECURITY_AUDIT.md` |
| Segurança da conta | **Feita nesta entrega.** Exclusão agendada com carência de 7 dias e banner em todas as sessões, 2FA TOTP opcional no login e nas ações sensíveis (QR code próprio, código de recuperação, dispositivos lembrados por 30 dias, `claude/twofa-login`, migração 1038), sair das outras sessões. Troca de senha feita. O segredo TOTP é cifrado em repouso (`claude/secret-box`, migração 1032, `TALKBYTE_SECRET_KEY` ou `server-secret.key`) | `claude/secure-delete`, migração 1031 |
| Presença e digitação (canal, thread, conversa direta e sala de comunidade) | **Feita.** "N pessoas online" e "Fulano está digitando…" por SSE, sem polling novo e sem gravar nada; opção "Ficar oculto" em Configurações (reciprocidade). Só instância única (estado em memória, como o LiveHub) | `claude/presence`, migração 1033; threads e comunidades em `claude/presence-rooms` (sem migração, bloqueio nos dois sentidos, taxa por conta) |
| LGPD fase 1: central de privacidade | **Feita (1039).** Meus dados, preferências com histórico imutável, sessões, solicitações do art. 18 com protocolo e prazo de 15 dias, fila de responsáveis (`TALKBYTE_PRIVACY_OFFICERS`), canal público sem login, documentos legais versionados (nenhum vigente até aprovação). Falta: minutas aprovadas, incidentes, retenção, fornecedores, painel empresarial, 2FA no login (outro branch) | `claude/lgpd-fase1`, `compliance/LGPD_MATRIZ.md` |
| LGPD fase 2: ciclo de vida dos dados | **Feita (1040).** Registro de exclusões com reaplicação após restauração (`pg_dump` e `pg_restore` reais), agendador único de retenção com padrões conservadores, bloqueio de dados do art. 18, IV e 2FA obrigatória para responsáveis e moderadores. Falta: prazos legais validados, backups com expiração, incidentes, fornecedores, painel empresarial | `claude/lgpd-fase2`, `compliance/LGPD_MATRIZ.md` |
| LGPD fase 6: passkeys, integridade da trilha e revogação emergencial | **Feita (1047–1049).** Passkeys WebAuthn (ES256 e RS256, UV obrigatória, sem dependência), login sem senha e segundo passo, cadeia de hash da trilha com verificação por tela e script e revogação emergencial (tela e linha de comando) com trilha e incidente. Falta (fase 7 fez): ver a linha seguinte | `claude/lgpd-fase6` |
| LGPD lacunas: segredos em prompts, portabilidade, exceções da exclusão, riscos, SBOM | **Feita (sem migração).** Ver CHANGELOG. Falta: permissões granulares por agente e subagente (LGPD-085, 032, 127), painel de integrações (111), limite por conta no login (050, 051) e o que depende do dono e do jurídico. | 
| LGPD fase 7: rotação do token, alertas, passkey nas ações sensíveis e cópia da ponta | **Feita (1050–1052).** Token de sessão trocado a cada 6 h e após senha ou 2FA, com janela de 30 s e detecção de reutilização; alertas persistentes dentro do app com "Não fui eu"; passkey no lugar do código ao exportar, excluir e trocar a senha; `TALKBYTE_AUDIT_HEAD_FILE`; inventário de cookies e varredura de rastreadores. Falta: alerta por e-mail (provedor), RLS e isolamento de cache e fila, controle de anexos, permissões de agentes no painel. Depois (1053): passkey vale como fator forte de responsáveis de privacidade e moderadores (conta com 2FA ou passkey e sessão aberta com um deles; revogação emergencial aceita a passkey); troca do token a cada 6 h mantida por decisão do dono | `claude/lgpd-fase7`, `claude/officer-passkey` |
| LGPD fase 8 (integração dos rascunhos #112–#115) | **Revisada e integrada em `claude/codex-integracao`.** RLS opcional por papel no PostgreSQL (solicitações do titular, incidentes, chat e leitura SSE; desligada por padrão), indicador de controle remoto com revogação em lote, dicionário de 543 campos e ordem das skills. Sem migrações novas. Removidos o teste do instalador no Windows da CI e as prévias 8–11. LGPD-060 segue parcial: falta validar em PostgreSQL de produção, cobrir escritas de edição e exclusão e medir a latência do LiveHub | `claude/codex-integracao`, `docs/LGPD_FASE8.md` |
| LGPD fase 8b: login por conta, integrações, política de IA, RLS de escrita | **Feita (1060–1062).** Limite de senhas por conta no banco com espera crescente e isenção de dispositivo lembrado e passkey, painel `/settings/integrations`, política de IA do workspace e RLS opcional nas escritas de edição e exclusão. Falta: alerta por e-mail, RLS das demais tabelas, controle de anexos, dados do jurídico | `claude/lgpd-fase8`, `docs/LGPD_FASE8.md` |
| LGPD fase 5: incidentes do workspace, convidados com validade, idade mínima | **Feita (1044–1046).** Dono registra incidentes do próprio workspace (isolados da plataforma); a CEZBYTE avisa donos de workspaces afetados com prazo de ciência registrado; convidados com validade removidos pelo agendador com trilha; relatório de contagens no painel; declaração de idade mínima sem data de nascimento; expurgo de backups antigos (`scripts/prune-backups.mjs`); estudo de E2EE. | Falta: dados reais, prazos, bases, DPA e idade mínima validados pelo jurídico; rotina real de backups; decisão sobre E2EE |
| LGPD fase 4: painel do controlador do workspace | **Feita (1043).** `/workspace-privacy` para o dono: pedidos com prazo, retenção opcional de mensagens (aviso de 7 dias), 2FA obrigatória, exportação, trilha do workspace e quadro de poderes do administrador. Eventos de convites, papéis, remoções e canais na trilha. | Fase 5: incidentes do workspace, aviso ao controlador cliente, convidados expirados, relatórios |
| LGPD fase 3: incidentes e trilha de auditoria | **Feita (1041, 1042).** Registro de incidentes com linha do tempo imutável, guarda mínima de 5 anos, avaliação de risco, decisões de comunicação, prazos e exportação JSON; trilha de auditoria unificada com correlação e IP truncado; plano e modelos em `compliance/security/`; prova de que não há leitura administrativa de conversas. Falta: texto normativo e prazos validados pelo jurídico, contatos e plantão reais, painel empresarial, fornecedores | `claude/lgpd-fase3`, `compliance/LGPD_MATRIZ.md` |
| Threads em comunidades e mensagens fixadas (canal e sala) | **Feitas (1055 e 1056).** Fio por mensagem da sala ao vivo, com presença, edição, remoção e moderação; fixadas (até 5) com trilha. Falta: reações e denúncia de respostas em comunidades | `claude/threads-pins` |
| Reações em mensagens (canal, thread e conversa direta) | **Feitas (1054).** Seis reações fixas, contagem ao vivo, só quem escreve reage, apagadas junto com a mensagem e a conta, exportadas e inventariadas. Falta: comunidades e mensagens fixadas | `claude/reacoes` |
| Reações e denúncia de respostas em comunidades; acabamento visual em 390 px | **Feitas (1063 e 1064).** Mesmas seis reações da lista fechada nas salas e nos fios, ao vivo (só contagens), só membros ativos sem silêncio, bloqueio esconde, exportadas e apagadas com a conta; denúncia de resposta na mesma fila de moderação; título do canal inteiro e tabelas empilhadas em tela estreita. | `claude/acabamento-comunidades` |
| Busca de mensagens (canal, thread e conversa direta) | **Feita.** Campo na barra lateral e atalho `/`, trecho destacado, link para a mensagem; autorização na própria consulta, apagadas fora, "Conta removida", sem total, cursor composto, 30 por minuto por conta; índices trigram. Comunidades ficam de fora | `claude/message-search`, migração 1037 |
| Editar e apagar as próprias mensagens (canal, thread e conversa direta) | **Feito.** "Opções" na própria mensagem (editar com "(editado)", apagar com "Mensagem apagada."), tempo real pelo evento `updated`, teto de 120 alterações por hora e por conta, texto apagado sai do banco e das menções e da exportação. Moderador apagar mensagem alheia fica para o dono decidir | `claude/message-edit`, migração 1036 |
| Aviso e recurso da denúncia de perfil | **Feito.** Aviso em Meu perfil quando o perfil é limpo ou suspenso (sem quem denunciou), um recurso por aviso em 14 dias, fila de recursos na moderação; aceitar levanta a suspensão do aviso e devolve o texto se o perfil ainda está vazio | `claude/profile-appeal`, migração 1035 |
| Denúncia de perfil de dev | **Feita.** Botão "Denunciar perfil", fila em `/posts/moderation` e decisões arquivar, limpar e limpar e suspender do Feed; mesma moderação do Feed | `claude/profile-report`, migração 1034 |
| Temas e design system | **Sete temas implementados.** Configurações salva a escolha por conta (`account.theme`, migração 1009) e oferece miniaturas e “Seguir o sistema”. “Só neste aparelho” feito em 14/12/2026 (ver item 10), mais o tema Terminal. | PR #49 (`d7dda3b`, `367c939`, `ee28534`) |

Design system (sem trocar cores): escalas `--fs-*`, `--space-*`, `--radius*` e `--control-h*` em `:root` de `apps/web/public/style.css`; botões primário, secundário, ghost e perigo; cabeçalho com abas e `aria-current`; cartões e formulários padronizados. Nenhuma variável de cor foi alterada. Navegação do workspace feita: atalhos essenciais na barra superior, Canais no topo da lateral, "Mais ferramentas" recolhível, engrenagem de Configurações no rodapé e ícones distintos por destino. A mesma navegação vale em Mensagens diretas, thread e sala de comunidade (comunidades isoladas: sem Mensagens diretas nem dados de workspace; gaveta no celular; rodapé com "Perfil").

Todos os 49 PRs estão em rascunho e empilhados. Nada foi para a `main`. Ver a decisão D1 na seção 10.

---

## 1. Visão e regras

### O que o TalkByte é

Um app estilo Slack e Discord feito para devs, que junta num lugar só:

1. As IAs de programação que a pessoa **já usa** (Claude Code, Codex, IA local, Cursor, v0 e outras), conectadas pelo computador dela.
2. Controle dessas IAs **pelo celular**, de onde a pessoa estiver, por chat.
3. Um chat individual para cada IA e um chat compartilhado onde as IAs avisam quando o limite voltou.
4. Comunicação de trabalho: vários workspaces, canais, mensagens diretas e threads.
5. Comunidades com tema e linguagem, como a "Dev com SI".
6. Dois feeds: o feed próprio do TalkByte para devs e o feed do X.
7. Um repertório de skills personalizadas para Claude e Codex.

### O que o TalkByte não é

- **Não tem IA própria.** Não vende tokens, não revende modelos e não usa chave de API do TalkByte. Cada IA roda na conta e no computador do usuário.
- Não é um executor de comandos remoto. Pelo celular só se faz o que o adaptador anuncia e o dono aprova.
- Não guarda senha, cookie ou token de outra ferramenta em texto. Não faz scraping.

### Plataformas, nesta ordem

1. Desktop Windows 10/11 x64 e Linux x64 (Electron já existente, servidor local em loopback).
2. Celular pela PWA (Android e iPhone), ligada ao desktop.
3. App nativo de celular só se a PWA não der conta (notificações no iPhone, por exemplo). Fora do escopo agora.

### Regras que valem para todas as etapas

- Começar pelo mais difícil. Uma etapa por vez, em incrementos pequenos.
- Cada etapa termina com: lint, typecheck, build, `npm test`, testes de navegador da etapa, ensaio PostgreSQL quando mexer em escrita com permissão, Gitleaks, Semgrep e `npm audit`.
- Commit e push ao fim de cada sub-etapa. PR em rascunho empilhado sobre o anterior. **Sem merge, sem force push, sem release publicada, sem custo** sem o sim do dono.
- Nunca versionar `.env` e variantes, chaves, tokens, dados pessoais, bancos, logs ou backups.
- Atualizar HANDOFF.md ("Próximo Passo Exato"), CLAUDE.md, docs/PROJECT_STATE.md, docs/CLAUDE_ROADMAP.md, CHANGELOG.md e marcar a etapa como feita **neste** plano.
- A interface só mostra o que de fato funciona. Capacidade não verificada aparece como "indisponível".
- Todo PR mergeado traz no corpo "O que mudou" e "Como testar no Windows" (o dono testa cada merge com `scripts\desktop\windows-local.ps1`; ver docs/TESTES_DESKTOP.md).

### O que conta como "pronto" no produto inteiro

O TalkByte 1.0 está pronto quando, num Windows e num Linux reais e num celular real:

1. A pessoa instala o desktop, cria conta e conecta pelo menos Claude Code, Codex e uma IA local.
2. Vincula o celular, manda uma tarefa para cada IA pelo celular, aprova pelo celular e vê a resposta chegar no chat certo.
3. Recebe no celular e no desktop o aviso de que um limite voltou, sem aviso falso.
4. Usa dois workspaces, uma comunidade, os dois feeds e o repertório de skills.
5. Troca o tema nas configurações.
6. A auditoria final (etapa 12) passou sem achado crítico ou alto aberto.

---

## 2. Arquitetura geral

```
 Celular (PWA)                     Servidor TalkByte                    Computador do usuário
 ─────────────                     ─────────────────                    ─────────────────────
 Navegador / PWA  ── HTTPS + SSE ─▶ Node 24 + TypeScript   ◀── saída ── Bridge (Node)
 Web Push         ◀── push ──────── HTML + SSE + API        HTTPS+SSE    ├─ adaptador Claude Code
                                    PostgreSQL / PGlite                  ├─ adaptador Codex
 Desktop (Electron) ─ loopback ───▶ (mesmo servidor, modo               ├─ adaptador IA local (Ollama)
                                    local no próprio PC)                 ├─ adaptador Cursor (a verificar)
                                                                         └─ adaptador v0 (a verificar)
```

### Peças

| Peça | Hoje | Daqui para frente |
| --- | --- | --- |
| Servidor web | `apps/web/src/server.ts`, HTML gerado no servidor, SSE em `live.ts` | Continua. Cada módulo novo vira um arquivo em `apps/web/src` com rotas registradas no `server.ts` |
| Banco | PGlite no desktop, PostgreSQL opcional, migrações em `migration-plan.ts` | Continua. Uma migração numerada por etapa (seção 8). SQL parametrizado sempre |
| IP do cliente | `TALKBYTE_TRUSTED_PROXIES` (IPs/CIDR; padrão vazio ignora `X-Forwarded-For`): limite de login por cliente real atrás de proxy | Mensagens de canal, thread, DM e comunidade sem bidi/controles; Escape fecha `<details>` |
| Jobs de agente | Lease de 30 s por instância (`owner_instance`, `lease_until`, `epoch`, migração 1028): abrir um segundo processo não derruba jobs vivos; recuperação por lease vencido e fencing de escrita | Só PostgreSQL; PGlite inalterado |
| Tempo real | SSE com cursor por canal; agendador central `live-hub.ts` (inclui sessões de agente e remotas; remoções de sala por cursor composto `(removed_at, id)`, resolvido; uma consulta de novidades por alvo e uma de revalidação em lote por tick, pool nunca saturado; 500 conexões, 0 recusas; despertador LISTEN/NOTIFY `talkbyte_live` antecipa o tick de 1 s, p95 de 395 para 118 ms em PostgreSQL) | Continua com SSE. Novo barramento interno `events.ts` para fechar streams quando o acesso muda (vem da Parte C) |
| Sessões | Limpeza em lotes das sessões vencidas há mais de 1 h (`session-cleanup.ts`, migração 1024, trava consultiva, pula sob pressão do pool) | Sem mudança de modelo; renovação/rotação de sessão fica para a Parte C |
| Busca | Índices trigrama (`pg_trgm`, migração 1026) para a busca por trecho de comunidades e skills; busca de 200 000 linhas de ~65 ms para ~1 ms no PostgreSQL | Termos de 1 a 2 caracteres seguem sem índice; a migração dispensa os índices se a extensão não puder ser criada |
| Desktop | Electron com Node embutido, servidor em loopback com porta dinâmica e credencial efêmera | Continua. Ganha notificações nativas e a tela de conexões de IA |
| Bridge | `apps/bridge`, conexão de saída, pareamento (10 dispositivos por workspace), concessão de uso único, só Ollama executa; auditado em 14/12/2026 (SECURITY_AUDIT, "Bridge"), pastas e celular ainda por auditar | Vira o host dos adaptadores (seção 3). Roda junto do desktop |
| Celular | PWA com tela offline, manifesto e ícones | Ganha vínculo com o desktop, chats de IA, aprovações e Web Push |

### Como o desktop se liga ao celular

O servidor do desktop escuta só em loopback e assim deve ficar. Para o celular alcançar as IAs do computador, os dois precisam falar com **um servidor que ambos alcancem**. O Bridge do computador sempre abre a conexão de saída. Nada no computador fica exposto à internet.

Fluxo de vínculo:

1. No desktop, o dono abre **Dispositivos → Vincular celular**. O servidor cria um código de vínculo de uso único, válido por 5 minutos. Só o hash é guardado.
2. A tela mostra o código e um QR com o endereço do servidor e o código. Nunca com credencial.
3. No celular, o dono entra na mesma conta e digita ou lê o código. O servidor confere conta, prazo e uso único, e cria um `device_link` ligando o aparelho móvel àquele computador.
4. O desktop mostra "Celular X quer controlar este computador. Permitir?". Sem o sim no desktop, o vínculo não vale.
5. A partir daí, tarefas do celular viram pedidos para o Bridge daquele computador, com o mesmo fluxo de aprovação e concessão de uso único que já existe.
6. Revogar no desktop ou no celular encerra na hora os streams e as concessões daquele vínculo.

Onde fica o servidor que os dois alcançam é uma decisão do dono (D2 na seção 10).

### Segurança transversal

- Toda rota revalida sessão, workspace, papel e recurso no backend. A interface nunca é a única barreira.
- Escritas com permissão travam na ordem sessão → associação → recurso, na mesma transação, em `READ COMMITTED` (regra que já existe no CLAUDE.md).
- Segredos de terceiros (token do X, chave do v0, chaves VAPID) ficam no cofre do sistema operacional pelo Bridge ou pelo desktop: DPAPI ou Credential Manager no Windows, Secret Service no Linux. O banco guarda só uma referência opaca.
- Prompts e respostas das IAs continuam voláteis por padrão. Guardar histórico vira uma opção explícita do dono, por chat, com prazo de retenção.
- Dados da conta (LGPD, parcial): a pessoa baixa os próprios dados em JSON (senha, 3 por hora) e exclui a conta por anonimização (`account-data.ts`): mensagens de canal, thread, comunidade e DM ficam como "Conta removida" (DM só para leitura da outra pessoa), o resto é apagado. Prazos de retenção, quarentena do nome de usuário, transferência de dono e criptografia em repouso aguardam decisão do dono.
- Notificações nunca levam conteúdo de chat. Só "Codex respondeu" ou "Limite do Claude voltou".

---

## 3. Camada de IAs

### 3.1 Contrato único do adaptador

Cada IA é um adaptador no Bridge que implementa o mesmo contrato. Adicionar uma IA nova não pode exigir mudar as outras.

```ts
// apps/bridge/adapters/contract.ts (proposto; hoje os adaptadores são .mjs)
type Capability =
  | 'detect'          // sabe se a ferramenta está instalada e qual versão
  | 'auth.status'     // sabe se a pessoa está logada na ferramenta
  | 'models.list'
  | 'chat.text'       // manda texto e recebe resposta em streaming
  | 'session.resume'  // continua uma conversa anterior da própria ferramenta
  | 'approval.relay'  // repassa pedidos de permissão da ferramenta (editar arquivo, rodar comando)
  | 'cancel'          // pede para parar
  | 'cancel.confirm'  // consegue confirmar que parou de verdade
  | 'limit.read';     // lê o estado do limite por fonte oficial

interface AgentAdapter {
  id: string;                         // 'claude-code', 'codex', 'ollama', 'cursor', 'v0'
  kind: 'cli' | 'sdk' | 'local-http' | 'cloud-api';
  contractVersion: number;
  detect(): Promise<{ installed: boolean; version?: string }>;
  capabilities(): Promise<Capability[]>;          // só o que foi verificado nesta máquina
  authStatus?(): Promise<'ok' | 'missing' | 'unknown'>;
  models?(): Promise<string[]>;
  start(req: StartRequest, grant: Grant): AsyncIterable<AgentEvent>;
  cancel?(sessionId: string): Promise<'requested' | 'confirmed' | 'unknown'>;
  readLimit?(model: string): Promise<LimitSample | null>;
}

type AgentEvent =
  | { type: 'text'; seq: number; delta: string }
  | { type: 'approval'; seq: number; id: string; summary: string; scope: 'read' | 'write' | 'command' }
  | { type: 'status'; seq: number; state: 'running' | 'waiting' | 'done' | 'failed' | 'cancelled' }
  | { type: 'error'; seq: number; code: string };   // sem texto privado do provedor
```

Regras do contrato:

- O servidor só oferece na tela o que `capabilities()` devolveu. O que não foi verificado fica cinza com "indisponível nesta máquina".
- Cada `start` exige uma concessão (`Grant`) de uso único, curta, presa a dono, workspace, dispositivo, adaptador, modelo e operação. Isso já existe para o Ollama (migração 1005) e passa a valer para todos.
- Eventos têm `seq` crescente por sessão. O servidor rejeita repetição, buraco e evento depois do fim.
- Limites de tamanho por evento e por sessão, como no contrato Claude atual (512 frames, 64 KiB).
- Nenhum adaptador executa comando arbitrário. Pedido de permissão da própria ferramenta vira um evento `approval` que o dono responde no desktop ou no celular.

### 3.2 Adaptadores previstos

Cada linha precisa ser confirmada na documentação oficial da ferramenta antes de ser implementada. Nada de endpoint não documentado, cookie copiado ou login contornado.

| Adaptador | Interface oficial a usar | Login | Estado |
| --- | --- | --- | --- |
| IA local (Ollama) | API HTTP local do Ollama | Nenhum | Execução de texto pronta. Falta teste com modelo real |
| Claude Code | Claude Agent SDK ou a CLI `claude` em modo não interativo com saída JSON em streaming | A própria conta do usuário, já logada na CLI | Execução de texto pronta pelo Bridge (`start-claude`, migração 1065), sem ferramentas, verificada com binário simulado. Falta teste real do dono |
| Codex | Codex App Server (JSON-RPC por stdio) | A própria conta do usuário, já logada na CLI | Inicialização validada. Falta execução e aprovações |
| Cursor | CLI de agente do Cursor, se a documentação oficial permitir uso não interativo | Conta do usuário | A verificar |
| Vercel v0 | API oficial do v0, com a chave do próprio usuário guardada no cofre do sistema | Chave do usuário | A verificar, inclusive custo |
| Outras (Gemini CLI, Aider, Copilot CLI e similares) | A mesma regra: só interface oficial | Conta do usuário | Fila para depois do 1.0 |

### 3.3 Controle remoto pelo celular

Fluxo de uma tarefa mandada do celular:

1. O celular manda o texto para o servidor, no chat daquela IA, com o vínculo do aparelho.
2. O servidor confere sessão, vínculo, workspace, adaptador e operação. Cria a tentativa e a concessão.
3. O Bridge do computador recebe pela conexão de saída, confere a concessão e o estado e chama o adaptador.
4. Eventos voltam pelo mesmo caminho e chegam ao chat da IA por SSE.
5. Se a IA pedir permissão (editar arquivo, rodar teste), o pedido aparece no celular e no desktop. A primeira resposta vale. A aprovação é presa à tentativa e não serve para outra.
6. Cancelar no celular manda `cancel`. A tela distingue "pedido de parada enviado", "Bridge recebeu", "ferramenta confirmou que parou" e "não foi possível confirmar".

Projetos: a IA só trabalha em pastas que o dono autorizou **no desktop** (Parte de autorização de projetos do protocolo). O celular escolhe entre essas pastas e não digita caminho.

### 3.4 Segurança do controle remoto

- Vínculo do celular expira se ficar 30 dias sem uso e pode ser revogado nos dois lados.
- Ações de escrita ou comando pedidas pelo celular exigem a aprovação da própria ferramenta repassada, nunca um "permitir tudo".
- Limite de tarefas simultâneas por computador (padrão 2) e de tarefas por minuto por vínculo.
- Toda tentativa gera auditoria com metadados (quem, quando, qual IA, resultado), sem prompt nem resposta.
- Se o computador ficar offline, o celular mostra "computador desconectado" e não enfileira tarefa para depois. Repetir é decisão do dono.

---

## 4. Chats de IA

Dois tipos de chat, **sempre separados**, no código, no banco e na tela.

### 4.1 Chat individual por IA

- Um chat por conexão (IA + computador). Claude no PC de casa e Claude no notebook são dois chats.
- Fica na lateral, numa seção própria "IAs", com ícone da ferramenta, nome do computador e estado (online, ocupado, offline, limite atingido).
- Dentro do chat: mensagens do dono, resposta em streaming, cartões de aprovação, estado da tentativa, botão de parar.
- O texto é volátil por padrão e some ao fechar. O dono pode ligar "guardar histórico deste chat" com retenção de 7, 30 ou 90 dias. Guardado, o texto fica no banco só desse dono.
- Ninguém mais do workspace vê os chats de IA de outra pessoa.

### 4.2 Chat de avisos de limite

- Um único chat por conta, chamado **Avisos das IAs**, fixo no topo da seção "IAs". Ninguém escreve nele. Só as IAs postam.
- Um aviso por retorno de limite confirmado por fonte oficial. Estado desconhecido não gera aviso.
- Formato: "Limite do Codex voltou · PC de casa · 14:05". Sem saldo inventado.
- Contador de não lidos, marcar como lido, e notificação no desktop e no celular, com consentimento.
- Lembrete estimado (opcional): quando a própria ferramenta informar o horário de reset, o dono pode pedir um lembrete. Ele aparece com o rótulo "Estimado", diferente de "Confirmado", e nunca diz que o limite voltou.
- Os avisos ficam no banco desde a etapa 5 (migração 1068).

### 4.3 Notificações

| Onde | Como | Observação |
| --- | --- | --- |
| Desktop | Notificação nativa do Electron | Só com o app aberto ou na bandeja |
| Navegador | API de Notificações com permissão pedida por um botão, nunca ao abrir a página | Já existe por consentimento na página |
| Celular | Web Push da PWA, com chaves geradas na instalação do servidor e guardadas fora do Git | No iPhone, só com a PWA instalada na tela inicial |

Preferências por conta: avisos de limite (ligado), resposta de IA terminada (ligado), menções (ligado), feeds (desligado).

---

## 5. Workspaces e comunidades

### 5.1 Workspaces (Parte C)

Segue o [WORKSPACES_PLAN](WORKSPACES_PLAN.md) do PR #49. Resumo:

- Uma conta pode ter vários workspaces (empresa própria, outra empresa, clientes) e participar dos de outras pessoas.
- Papéis: **Dono**, **Admin**, **Membro**, **Convidado**.

| Ação | Dono | Admin | Membro | Convidado |
| --- | --- | --- | --- | --- |
| Ler canais permitidos | Sim | Sim | Sim | Sim |
| Escrever em canais e threads | Sim | Sim | Sim | Não |
| Mensagens diretas | Sim | Sim | Sim | Não |
| Criar canal | Sim | Sim | Não | Não |
| Convidar e remover membros e convidados | Sim | Sim | Não | Não |
| Nomear e remover admins, renomear e apagar o workspace | Sim | Não | Não | Não |
| Sair | Não (precisa transferir) | Sim | Sim | Sim |

- Convites de uso único, 24 horas, só o hash guardado.
- Trocar de papel, remover ou alternar de workspace fecha na hora os streams antigos.
- Os chats de IA e os avisos são da **conta**, não do workspace. Trocar de workspace não esconde as IAs.

### 5.2 Comunidades (Parte D)

Comunidades são diferentes de workspaces: são abertas ou com pedido de entrada, têm tema e linguagem, e servem para conversar com devs que você não conhece.

- Campos: nome, descrição, tema (IA, SI e AGI, web, mobile, dados, carreira, SaaS, segurança), linguagem (TypeScript, Python, Rust, Go e outras, ou "geral"), idioma, visibilidade (pública ou com aprovação).
- Papéis: **Dono**, **Moderador**, **Membro**. Moderador apaga mensagem, silencia por tempo e expulsa.
- Salas: cada comunidade nasce com `#geral` e pode ter até 20 salas.
- Catálogo com busca por tema, linguagem e idioma.
- Denúncia de mensagem e de pessoa. Bloqueio pessoal (você deixa de ver a pessoa).
- Antispam: limite de mensagens por minuto, conta nova não posta link na primeira hora, links sem pré-visualização automática.
- **Dev com SI**: primeira comunidade, criada pelo dono do servidor pela tela de comunidades (não por migração). Tema "SI e AGI", linguagem "geral", idioma português. SI = superinteligência.

---

## 6. Feeds e skills

### 6.1 Feed próprio do TalkByte (Parte E)

Uma rede social para devs dentro do app, separada do RSS/Atom que já existe e do X.

**Perfil de dev (feito, migração 1027):** `/posts/u/<usuário>` com título, bio sem links, até 5 linguagens, seguidores e publicações do autor; só para perfis que aceitaram ser encontrados. **Denúncia de perfil (feita, migração 1034):** botão no perfil e fila na moderação do Feed (arquivar, limpar título e bio, limpar e suspender).

- Publicação: texto até 2.000 caracteres, bloco de código ou log com linguagem, até 4 links, um print. Sem HTML. **Feito (migração 1071):** tipos Projeto, Erro e Pedido de conselho, prints, reações, edição, denúncia de comentário, máscara de segredos, aviso ao vivo e o RSS/Atom como subaba Fontes. Visível para contas do servidor. **Feito (migração 1072):** avisos com contador ao vivo, menções `@usuario`, busca de publicações e pessoas, listas de seguidores e seguindo e bloqueio pelo Feed nos dois sentidos.
- Tópicos fixos: IA, SI, AGI, programação, carreira dev, abrir um SaaS, ferramentas, vagas.
- Ações: curtir, reagir, comentar (um nível de resposta), salvar, denunciar, editar e apagar o que é seu.
- Abas: **Seguindo**, **Tópicos**, **Recentes**. Ordem cronológica. Sem algoritmo de recomendação no 1.0.
- Seguir pessoas pelo nome de usuário ou pelo código de 11 caracteres (vem da Parte B).
- Moderação: fila de denúncias para o dono do servidor, ocultar publicação, suspender conta do feed.
- Paginação por cursor. Limite de publicações por hora.

### 6.2 Feed do X (Parte G)

- Aba **X** separada, desligada por padrão.
- Conexão por OAuth 2.0 com PKCE e estado, usando um app de desenvolvedor criado pelo próprio usuário. As credenciais desse app ficam na configuração privada local (`scripts/setup`), nunca no repositório. O token fica no cofre do sistema.
- Antes de implementar, confirmar na documentação oficial do X os escopos, limites e **custo** da leitura da timeline. Se ler a timeline exigir plano pago, a aba fica desligada com o texto "Requer plano de API do X" e nada é contratado.
- Não chamar a timeline cronológica de "Para você". Sem senha, sem cookie, sem scraping.
- Desconectar apaga token e itens guardados.

### 6.3 Repertório de skills (Parte F)

- Uma skill tem: nome, descrição, autor, versão, licença obrigatória, ferramentas compatíveis (Claude, Codex ou ambas), conteúdo em Markdown e hash SHA-256 por versão.
- Para Claude: exporta uma pasta com `SKILL.md` no formato de skills do Claude Code. Para Codex: exporta no formato de skills do Codex. Confirmar os dois formatos na documentação oficial na hora de implementar.
- Fluxo: criar → revisar a diferença entre versões → publicar no workspace, numa comunidade ou só para si → outra pessoa baixa a versão exata.
- O TalkByte **nunca executa** o conteúdo de uma skill, nem scripts ou hooks que venham junto. Arquivos que não sejam Markdown ou texto são recusados no 1.0.
- O hash é conferido ao baixar. Conteúdo alterado é recusado.

---

## 7. Visual e temas

### 7.1 Tema padrão: TalkByte

Preto como cor principal. Amarelo-dourado em detalhes de destaque. Vermelho em detalhes de ação e alerta. Texto branco.

Onde cada cor entra (como já aplicado no PR #49, "Temas 1"):

- **Preto**: fundo, lateral, chats, cartões. Tons de preto e grafite separam as camadas.
- **Amarelo-dourado**: botões de ação, anel de foco do teclado, item selecionado, não lidos, menções e links.
- **Vermelho**: detalhes de sinal, como o `>_` da marca, o botão de parar a IA, limite atingido, erros e alertas.
- **Branco**: todo texto principal. Cinza claro para texto secundário.

### 7.2 Variáveis de tema

As variáveis por função já existem em `apps/web/public/style.css` desde o PR #49. Todas as telas usam só elas. Nenhuma cor fixa no CSS fora dos blocos de tema. A etapa 10 só acrescenta `--success` e os blocos dos outros temas.

| Variável | Uso |
| --- | --- |
| `--canvas` | Fundo da janela |
| `--panel` | Lateral e painéis |
| `--surface` | Cartões, mensagens em destaque, campos |
| `--raised` / `--hover` | Elementos elevados e estado de passar o mouse |
| `--border` | Linhas e divisórias decorativas |
| `--control` | Borda de campos e botões secundários (mínimo 3:1) |
| `--text` / `--muted` | Texto principal e secundário |
| `--accent` / `--on-accent` / `--accent-hover` | Botão de ação, o texto sobre ele e o estado de passar o mouse |
| `--highlight` / `--selected` | Anel de foco e fundo do item selecionado |
| `--link` | Links |
| `--signal` / `--tint` | Detalhe vermelho e o fundo suave dele |
| `--danger` | Texto de erro |
| `--success` | Confirmações (nova) |

### 7.3 Temas e valores

Contraste medido pela fórmula do WCAG 2.1, sempre no pior caso entre `--canvas` e `--surface`. Todo texto passa de 4,5:1 e toda borda de controle e detalhe de sinal passa de 3:1. A coluna TalkByte repete os valores que já estão no código.

| Variável | TalkByte (padrão) | Claro | Grafite | Meia-noite | Terminal | Alto contraste |
| --- | --- | --- | --- | --- | --- | --- |
| `--canvas` | `#09090B` | `#FFFFFF` | `#17181B` | `#0B1020` | `#090B0A` | `#000000` |
| `--panel` | `#141416` | `#F5F5F7` | `#1F2024` | `#111830` | `#101311` | `#000000` |
| `--surface` | `#1D1D20` | `#EBEBEF` | `#2A2B30` | `#18213D` | `#141715` | `#121212` |
| `--border` | `#37373D` | `#C9C9D1` | `#40414A` | `#2C3A5E` | `#2E352F` | `#FFFFFF` |
| `--control` | `#85858F` | `#6E6E78` | `#7E7F8B` | `#7486AB` | `#6E7C72` | `#FFFFFF` |
| `--text` | `#FFFFFF` | `#0A0A0C` | `#ECECF1` | `#E8EDF7` | `#E8EDE9` | `#FFFFFF` |
| `--muted` | `#BEBEC7` | `#4E4E58` | `#A9AAB5` | `#A6B2CC` | `#A3AEA6` | `#E6E6E6` |
| `--accent` | `#FFD54A` | `#FFC72C` | `#F5A524` | `#2563EB` | `#39E580` | `#FFE500` |
| `--on-accent` | `#09090B` | `#0A0A0C` | `#17181B` | `#FFFFFF` | `#090B0A` | `#000000` |
| `--highlight` | `#FFD54A` | `#0A0A0C` | `#F5A524` | `#22D3EE` | `#39E580` | `#FFE500` |
| `--link` | `#FFDF73` | `#B00E28` | `#F7B955` | `#7CB4FF` | `#6EF0A3` | `#FFE500` |
| `--signal` | `#FF454F` | `#C8102E` | `#F87171` | `#F87171` | `#FACC15` | `#FF8A8A` |
| `--danger` | `#FF969B` | `#B91C1C` | `#F87171` | `#F87171` | `#F87171` | `#FF8A8A` |
| `--success` | `#4ADE80` | `#166534` | `#4ADE80` | `#34D399` | `#39E580` | `#7CFF7C` |

Contrastes do tema padrão no pior caso: texto 16,8:1, texto secundário 9,1:1, foco amarelo 11,9:1, links 12,9:1, texto preto no botão amarelo 14,1:1, vermelho de sinal 5,0:1 e borda de controle 4,6:1.

No tema Claro, o amarelo nunca é cor de texto. Ele só aparece como fundo de botão com texto preto por cima (12,7:1), e o foco passa a ser preto.

`--panel`, `--raised`, `--hover`, `--selected`, `--tint` e `--accent-hover` dos outros temas seguem a mesma lógica do padrão (um passo acima ou abaixo da cor vizinha) e são calculados na etapa 10 pelo mesmo teste de contraste.

Descrição de cada tema:

- **TalkByte**: preto com detalhes dourados e vermelhos. Padrão.
- **Claro**: fundo branco e texto preto, mantendo o vermelho e o dourado nos detalhes.
- **Grafite**: cinza-escuro neutro com âmbar, mais suave para longas horas.
- **Meia-noite**: azul-marinho com ciano.
- **Terminal**: a paleta verde antiga do protocolo v7, para quem gosta.
- **Alto contraste**: preto puro, branco e amarelo forte, para baixa visão.

### 7.4 Como a escolha funciona

- **Configurações → Aparência**: lista de temas com uma miniatura de cada, mais a opção "Seguir o sistema" (usa TalkByte no modo escuro e Claro no modo claro do sistema).
- A escolha fica salva na conta e vale em todos os aparelhos. O desktop e o celular podem ter uma escolha própria que sobrepõe a da conta ("só neste aparelho").
- O servidor já manda o HTML com `data-theme` na tag `<html>`, então a página não pisca com o tema errado ao abrir.
- Também em Aparência: tamanho da fonte (normal, grande, maior), densidade (confortável ou compacta) e "reduzir animações" (além de respeitar `prefers-reduced-motion`).
- A `theme-color` do manifesto e da meta tag muda junto com o tema.

### 7.5 Padrão de telas e componentes

- Estrutura do desktop: trilho de workspaces à esquerda, lateral com seções (Canais, Mensagens diretas, IAs, Comunidades), área central, painel direito opcional para thread ou detalhes.
- Navegação do celular: barra inferior com Início, IAs, Comunidades, Feed e Perfil.
- Componentes do design system: botão (principal, secundário, perigo, fantasma), campo, seleção, alternador, abas, menu, modal, gaveta, cartão, selo, avatar, tooltip, aviso, estado vazio, estado de erro, carregando, mensagem de chat, cartão de aprovação, bloco de código e indicador de streaming.
- Tipografia: fonte do sistema para texto e uma monoespaçada para código e para a marca `>_`. Sem fonte baixada de fora.
- Animações discretas, de até 200 ms.
- Conferir que o CLAUDE.md e o PRODUCT_SPEC não falam mais em "preto, cinza e verde".

---

## 8. Ordem das etapas

Do mais difícil para o mais fácil. Cada etapa tem uma migração própria quando mexe no banco. Os números de migração são propostas e devem seguir a sequência real no momento.

| # | Etapa | Base | Migração | Dificuldade |
| --- | --- | --- | --- | --- |
| 1 | C · Workspaces: interface (dados e acesso já feitos) | PR #49 | — | Alta |
| 2 | A1 · Gateway de IAs e adaptadores Claude e Codex | Etapa 1 | 1010 | Muito alta |
| 3 | A2 · Vínculo desktop–celular e controle remoto · **feito na rede local** (sem aprovação pelo celular; D2 pendente) | Etapa 2 | 1069 | Muito alta |
| 4 | A3 · Chat individual por IA · **feito** (porte do #53 sobre a `main`) | Etapa 3 | 1067 | Alta |
| 5 | A4 · Avisos de limite e notificações | Etapa 4 | 1013 | Alta |
| 6 | D · Comunidades e Dev com SI · **feito** | Etapa 5 | 1016 | Alta |
| 7 | G · Feed do X | Etapa 6 | 1015 | Alta (depende de custo) |
| 8 | E · Feed próprio do TalkByte · **feito** | Etapa 7 | 1018 | Média |
| 9 | F · Repertório de skills · **feito** | Etapa 8 | 1019 | Média |
| 10 | Temas · **feito**: “Só neste aparelho” (`appearance.js`, `localStorage`), fonte, densidade, animações, tema Terminal e contraste WCAG testado | Etapa 9 | 1020 (só a restrição `account_theme_check` para Terminal); fonte, densidade e animações ficam apenas no aparelho | Média e baixa |
| 11 | Adaptadores extras (Cursor, v0) | Etapa 10 | — | Média |
| 12 | Auditoria final e release 1.0 | Etapa 11 | — | Alta |
| — | B · Identidade | PR #48 | 1006, 1007 | **Feita** |
| Depois | Plugins do TalkByte para Claude e Codex | — | — | Só anotado |

Regra para telas novas antes da etapa 10: usar as variáveis por função que já existem no `style.css` (seção 7.2) e nunca cor fixa, para a troca de tema depois ser só trocar valores.

O Codex pode adiantar partes da etapa 10 no PR #49, como já fez com o Temas 1. Antes de começar uma etapa, conferir no GitHub o que já foi feito e marcar aqui.

---

### Etapa 1 · C · Workspaces: interface

**Já feito no PR #49.** Dados (1008, `deaf531`) e acesso (`5fbc2cc`): papéis, aceite único, saída, troca de papel, revogação de convites e fechamento de SSE por versão com NOTIFY depois do commit, com 15 testes de concorrência PostgreSQL.

**Objetivo.** Terminar a Parte C com as telas do WORKSPACES_PLAN, sem refazer dados e acesso. Os itens de dados e testes abaixo servem de conferência do que já entrou.

**Arquivos.** `apps/web/src/auth.ts`, `collaboration.ts`, `workspaces.ts`, `live.ts`, `server.ts`, `views.ts`, novo `apps/web/src/access-events.ts`, `apps/web/public/live.js`, `apps/web/public/style.css`, `tests/workspaces.test.ts`, `tests/postgres-concurrency.test.ts`, novo `tests/browser/workspaces.py`.

**Dados.** Nenhuma migração nova se o acesso do #49 já cobre versão de acesso por associação, papéis com `CHECK` e convites pendentes. Se faltar algo, criar a próxima migração livre.

**Telas.** Criar workspace por nome (cria espaço, organização e `#geral` juntos). Seletor no trilho com papel. Painel "Membros e convites" com trocar papel, remover (com confirmação) e convites pendentes. "Sair do workspace" para quem não é dono.

**Testes.** Conta com dois espaços próprios e dois de outros com papéis diferentes. Dois aceites do mesmo convite ao mesmo tempo. Remoção e rebaixamento contra escrita em duas conexões PostgreSQL, nas duas ordens. SSE aberto durante troca de papel, remoção e troca de workspace. URL adulterada com workspace alheio. Reinício do servidor com preferência de workspace inválida.

**Pronto quando.** Nenhuma escrita passa depois da perda do direito. Stream antigo fecha em até 1 segundo e não reconecta com o contexto velho. Convidado não escreve. Telas passam no teclado e em 390 px.

---

### Etapa 2 · A1 · Gateway de IAs e adaptadores Claude e Codex

**Objetivo.** Transformar o registro atual em um gateway genérico com o contrato da seção 3.1, e fazer Claude Code e Codex executarem texto de verdade pelo Bridge, com aprovação local.

**Arquivos.** `apps/bridge/adapters/contract.mjs` (novo, com tipos em JSDoc ou `.d.ts`), `registry.mjs`, `claude-contract.mjs` → `claude-code.mjs`, `codex-contract.mjs` → `codex.mjs`, `ollama.mjs` (adaptar ao contrato), `apps/bridge/bridge.mjs`, `apps/bridge/providers.mjs`, `apps/web/src/bridge.ts`, `agent-sessions.ts`, `remote-sessions.ts`, novo `apps/web/src/agent-connections.ts`, `docs/PROVIDER_CAPABILITIES.md`, `docs/REMOTE_PROTOCOL.md` (protocolo v3).

**Dados (1010).**
- `agent_connection (id uuid, owner_id, device_id, adapter_id, instance_label, contract_version, capabilities jsonb, auth_state, last_seen_at, revoked_at)`, único por `(device_id, adapter_id, instance_label)`.
- `agent_attempt` ganha `connection_id` e passa a aceitar qualquer adaptador, não só Ollama. A concessão de uso único da 1005 continua igual.

**Telas.** Integrações: lista de IAs detectadas em cada computador, com versão, login (ok, ausente, desconhecido) e capacidades. Botões conectar, diagnosticar, desconectar e revogar.

**Testes.** Contrato com adaptador sintético que mente capacidades (o servidor recusa operação não anunciada). Eventos fora de ordem, repetidos e depois do fim. Concessão reutilizada. Revogação durante o streaming. Dois adaptadores no mesmo computador ao mesmo tempo. Sondas reais de `claude` e `codex` só no computador do dono, documentadas em `docs/BRIDGE_LOCAL_TESTING.md`.

**Andamento (22/12/2026, migração 1065, `claude/adaptador-claude-code`, integrado aos chats, avisos, celular e vários adaptadores).** Claude Code executa texto pelo Bridge (`apps/bridge/adapters/claude-code.mjs`, comando `start-claude`), com aprovação local, concessão de uso único, permissões por provedor no servidor e sem ferramentas; verificado só com binário simulado, falta o teste real do dono. A migração 1065 não criou `agent_connection`: o provedor ficou em `agent_job.adapter` e na regra `talkbyte_device_allows` de quatro argumentos. Contrato único (`contract.mjs`) e a tela de detecção seguem pendentes.

**Andamento (22/12/2026, migração 1066, `claude/adaptador-codex`, empilhado no #132, integrado aos chats, avisos, celular e vários adaptadores).** Codex executa texto pelo Bridge (`apps/bridge/adapters/codex.mjs`, comando `start-codex`) pelo Codex App Server por stdio (escolhido em vez de `codex exec --json`, ver `docs/PROVIDER_CAPABILITIES.md`), com sandbox somente leitura e todo pedido de aprovação negado com falha fechada; permissões e política do workspace aceitam `codex` (1066 aditiva). Verificado só com binário simulado (`tests/fixtures/codex-sim.mjs`); falta o teste real do dono, que também confirma os nomes de métodos do App Server.

**Pronto quando.** Adicionar um adaptador sintético novo não muda nenhum outro arquivo de adaptador. Claude Code e Codex respondem a um texto no computador do dono, com aprovação local, e o cancelamento é registrado com o estado certo. Nenhuma capacidade não verificada aparece como disponível.

---

### Etapa 3 · A2 · Vínculo desktop–celular e controle remoto

**Feita em parte** na branch `claude/celular-computador` (migração 1069), reescrita sobre a `main` sem a A1: código e QR, Permitir no computador, lista e revogação, chats e avisos pelo celular ligado. **Fora desta entrega**: aprovar pelo celular (`approval_request`, sem adaptador com `approval.relay`), escolher projeto e acesso de outra rede (D2). O texto abaixo é o plano original (a 1011 citada não vale mais).

**Objetivo.** Vincular o celular ao computador e mandar tarefas e aprovações pelo celular com segurança (seções 2 e 3.3).

**Arquivos.** Novo `apps/web/src/device-link.ts`, `server.ts`, `views.ts`, `apps/web/public/remote.js`, `apps/web/public/pwa-client.js`, `apps/bridge/desktop.mjs`, `scripts/desktop/main.mjs`, `docs/REMOTE_PROTOCOL.md`, `docs/THREAT_MODEL.md`.

**Dados (1011).**
- `device_link_code (hash, owner_id, desktop_device_id, expires_at, used_at)`.
- `device_link (id, owner_id, desktop_device_id, mobile_session_family, approved_at, last_used_at, revoked_at)`.
- `approval_request (id, attempt_id, kind, summary, scope, created_at, decided_at, decided_by_link, decision)`, com uma decisão só por pedido.

**Telas.** Desktop: Dispositivos → Vincular celular (código e QR) e o pedido "Permitir este celular?". Celular: "Meus computadores", escolher computador, IA e projeto autorizado. Cartão de aprovação com Permitir e Recusar.

**Testes.** Código vencido, reutilizado e de outra conta. Vínculo sem o sim do desktop. Aprovação respondida no celular e no desktop ao mesmo tempo (vale só uma). Aprovação reaproveitada em outra tentativa. Revogação do vínculo com stream aberto. Computador offline. Navegador móvel emulado em 390 px.

**Pronto quando.** Pelo celular, em outra rede, o dono manda uma tarefa para o Claude ou o Codex do computador, aprova uma permissão e vê a resposta. Revogar corta tudo na hora. O computador continua sem porta aberta para a internet.

**Depende da decisão D2** (onde fica o servidor que os dois alcançam). Sem ela, a etapa pode ser feita e testada inteira em rede local.

---

### Etapa 4 · A3 · Chat individual por IA

**Feita** na branch `claude/chats-ia` (migração 1067), portando o rascunho #53 sobre a `main` sem depender da A1 nem da A2: a conexão é computador × adaptador × modelo anunciado pelo Bridge, e o protocolo continua o v2. O texto abaixo é o plano original (a 1012 citada não vale mais).

**Objetivo.** Seção "IAs" na lateral com um chat por conexão (seção 4.1).

**Arquivos.** Novo `apps/web/src/agent-chats.ts`, `agent-sessions.ts`, `views.ts`, `apps/web/public/agent.js`, `live.ts`, `style.css`.

**Dados (1012).**
- `agent_chat (id, owner_id, connection_id, keep_history boolean DEFAULT false, retention_days, created_at)`, único por `(owner_id, connection_id)`.
- `agent_chat_message (id, chat_id, role, body, created_at)`, só usada quando `keep_history` está ligado. Limpeza diária pela retenção.

**Telas.** Lista na lateral com ícone, computador e estado. Chat com streaming, cartões de aprovação, estado da tentativa e botão de parar. Opção "guardar histórico" com retenção.

**Testes.** Duas IAs respondendo ao mesmo tempo sem misturar texto. Mesma IA em dois computadores. Reconexão do SSE no meio do streaming. Outra conta tentando ler o chat. Retenção apagando no prazo. Texto volátil sumindo ao desconectar.

**Pronto quando.** Cada resposta chega só no chat certo, sem duplicar e sem vazar para os avisos. Com histórico desligado, nada do texto fica no banco.

---

### Etapa 5 · A4 · Avisos de limite e notificações

**Objetivo.** Chat "Avisos das IAs" persistente e notificações no desktop, navegador e celular (seções 4.2 e 4.3).

**Arquivos.** `apps/web/src/agent-notices.ts` (passa a usar o banco), novo `apps/web/src/notifications.ts`, novo `apps/web/src/web-push.ts`, `apps/web/public/limits.js`, `apps/web/public/pwa-client.js`, service worker da PWA, `scripts/desktop/main.mjs`, `scripts/setup/private-setup.mjs` (gera as chaves de push localmente).

**Dados (1013).**
- `limit_meter (connection_id, model, cycle, state, observed_at)`, chave `(connection_id, model)`.
- `limit_notice (id, owner_id, connection_id, model, cycle, kind CHECK (kind IN ('confirmed','estimated')), created_at, read_at)`, único por `(connection_id, model, cycle, kind)`.
- `notification_pref (account_id, limit_notices, agent_done, mentions, feeds)`.
- `push_subscription (id, account_id, endpoint_hash, endpoint, keys, created_at, revoked_at)`.

**Telas.** Chat de avisos fixo no topo da seção IAs, com não lidos. Configurações → Notificações com os quatro interruptores e o botão "Ativar notificações neste aparelho".

**Testes.** Evento repetido, atrasado, de ciclo antigo e de outra conta. Reinício do servidor (o aviso não some e não duplica). Permissão negada. Provedor sem fonte de limite (estado desconhecido, nenhum aviso). Payload do push sem conteúdo de chat. Lembrete estimado com o rótulo certo.

**Pronto quando.** Um aviso por retorno confirmado, sobrevivendo a reinício, e a notificação chega no desktop e na PWA instalada sem texto privado.

**Feito em 22/12/2026** (`claude/avisos-limite`), com a migração 1068 no lugar da 1013 e os medidores por computador, provedor e modelo (não há `agent_connection` na `main`). Entregue: sala persistente, contador, SSE, preferências dos dois tipos de aviso de limite, alerta do navegador, lembrete estimado opcional e Web Push sem corpo com chaves em `vapid.key`. Pendente: notificação nativa no Electron, interruptores de resposta concluída e menções, fonte oficial de cota e teste de push em celular.

---

### Etapa 6 · D · Comunidades e Dev com SI

**Objetivo.** Comunidades com catálogo, salas, moderação e a primeira comunidade "Dev com SI" (seção 5.2). **Feito em 14/12/2026** com a migração 1016 (1012–1015 ficam com #51–#54). Pendente: definir com o dono quem revisa denúncias contra o dono da comunidade.

**Arquivos.** Novo `apps/web/src/communities.ts`, `server.ts`, `views.ts`, `live.ts`, `style.css`, novo `tests/communities.test.ts`, novo `tests/browser/communities.py`.

**Dados (1014).**
- `community (id, slug UNIQUE, name, description, topic, language, locale, visibility, owner_id, created_at)`.
- `community_member (community_id, account_id, role, joined_at, muted_until, banned_at)`.
- `community_room (id, community_id, name)` e `community_message (id, room_id, author_id, body, created_at, deleted_at)`.
- `community_report (id, message_id, reporter_id, reason, created_at, resolved_at)` e `account_block (blocker_id, blocked_id)`.

**Telas.** Catálogo com filtros de tema, linguagem e idioma. Página da comunidade com salas e chat. Painel de moderação. Botões entrar, sair, denunciar e bloquear.

**Testes.** Expulsão durante leitura e escrita (mesma ordem de travas das mensagens de canal). Comunidade com aprovação recusando quem não foi aceito. Silenciado sem conseguir postar. Bloqueio escondendo a pessoa. Spam por limite de taxa. Isolamento entre comunidades e workspaces.

**Pronto quando.** Só membros habilitados escrevem, a moderação funciona na hora, e a "Dev com SI" pode ser criada pela tela com tema SI e AGI.

---

### Etapa 7 · G · Feed do X

**Objetivo.** Aba X oficial, desligada sem plano autorizado (seção 6.2).

**Antes de codar.** Confirmar na documentação oficial do X: escopos, limites e custo de ler a timeline e as contas seguidas. Registrar em `docs/FEED_INTEGRATIONS.md`. Se houver custo, parar e pedir decisão ao dono (D4).

**Arquivos.** Novo `apps/web/src/x-feed.ts`, `server.ts`, `views.ts`, `scripts/setup/private-setup.mjs`, `docs/PRIVATE_SETUP.md`, `docs/FEED_INTEGRATIONS.md`.

**Dados (1015).**
- `external_account (id, account_id, provider 'x', external_id_hash, secret_ref, scopes, connected_at, expires_at, revoked_at)`.
- `x_item (id, external_account_id, x_id, author_handle, text, created_at, fetched_at)` com retenção curta (7 dias).

**Telas.** Aba X com conectar, sincronizar agora, desconectar e apagar dados. Mensagem clara quando a conexão estiver desligada.

**Testes.** Respostas sintéticas do X. `state` inválido, PKCE errado, token vencido, revogação, limite de chamadas atingido, outra conta. Nenhum segredo no repositório (Gitleaks).

**Pronto quando.** Com app do usuário configurado e plano sem custo, a aba mostra a timeline. Sem isso, a aba fica desligada e o resto do app funciona igual.

---

### Etapa 8 · E · Feed próprio do TalkByte

**Objetivo.** Rede social para devs dentro do app (seção 6.1). **Feito em 14/12/2026** com a migração 1018, em `posts.ts` e rotas `/posts` (publicação até 2000 caracteres e 4 links, moderação por `TALKBYTE_FEED_MODERATORS`, suspensão do Feed, limites por hora). O RSS não mudou.

**Arquivos.** Novo `apps/web/src/social.ts`, `server.ts`, `views.ts`, `style.css`, novo `tests/social.test.ts`, novo `tests/browser/social.py`. O Feed RSS/Atom atual (`feed.ts`) não muda.

**Dados (1018).**
- `post (id, author_id, topic, body, created_at, edited_at, deleted_at, hidden_at)`.
- `post_comment (id, post_id, author_id, body, created_at, deleted_at)`.
- `post_like (post_id, account_id)`, `post_save (post_id, account_id)`, `follow (follower_id, followed_id)`.
- `post_report (id, post_id, reporter_id, reason, created_at, resolved_at)`.

**Telas.** Abas Seguindo, Tópicos e Recentes. Escrever publicação com bloco de código. Comentários. Fila de moderação para o dono do servidor.

**Testes.** HTML e script no texto (saem escapados). Paginação com publicações chegando no meio. Publicação apagada sumindo das listas. Conta suspensa sem postar. Limite por hora. Nenhuma mistura com o RSS ou o X.

**Pronto quando.** Pessoas autorizadas publicam, comentam e seguem, a moderação funciona, e os três feeds ficam separados.

---

### Etapa 9 · F · Repertório de skills

**Objetivo.** Catálogo de skills para Claude e Codex (seção 6.3). **Feito em 14/12/2026** com a migração 1019 (não 1017), em `skills.ts`, `skill-views.ts`, `skill-migration.ts` e rotas `/skills`. Diferenças do plano: sem `skill_share` (a visibilidade `private`, `link` ou `public` faz o papel, sem acoplar a workspaces e comunidades); `skill_file` guarda cada arquivo com sha256; `skill_report` e moderação por `TALKBYTE_FEED_MODERATORS`; sem `name` separado (o slug é o `name` do SKILL.md). O Claude Code foi confirmado na documentação oficial (`.claude/skills/<nome>/`). Para o Codex a exportação indica `.agents/skills/<nome>/` ou `~/.agents/skills/<nome>/` (documentação da OpenAI vista por busca); caminho a confirmar no teste do dono. O frontmatter aceita também `license` (igual à do formulário) e `compatibility`; `allowed-tools` e `metadata` são recusados.

**Antes de codar.** Confirmar na documentação oficial o formato de skill do Claude Code e o do Codex.

**Arquivos.** Novo `apps/web/src/skills.ts`, `server.ts`, `views.ts`, novo `tests/skills.test.ts`. Atualizar `docs/SKILLS_INVENTORY.md`.

**Dados (1019).**
- `skill (id, owner_id, slug, name, description, license, targets text[], visibility, created_at)`.
- `skill_version (id, skill_id, version, content, sha256, created_at)`, único por `(skill_id, version)`.
- `skill_share (skill_id, workspace_id NULL, community_id NULL, account_id NULL)`.

**Telas.** Catálogo com busca e filtro por ferramenta. Página da skill com versões e diferença entre elas. Criar, nova versão, compartilhar e exportar para Claude ou Codex.

**Testes.** Hash alterado recusado. Skill sem licença recusada. Arquivo binário recusado. Acesso de outra conta a skill privada. Exportação igual byte a byte à versão escolhida.

**Pronto quando.** Quem recebe baixa a versão exata autorizada, no formato da ferramenta, e nada é executado.

---

### Etapa 10 · Temas 2 e design system

**Feito no [PR #49](https://github.com/Zybyte0retr0/VibeSaaS/pull/49).** A migração 1009 criou `account.theme` para salvar a escolha por conta (`d7dda3b`). A 1010 completou sete paletas com testes de contraste (`367c939`). A 1011 acrescentou “Seguir o sistema” e o seletor em Configurações → Aparência ganhou miniaturas (`ee28534`). Reutilizar a coluna existente.

**Ainda falta** “Só neste aparelho”, tamanho de fonte, densidade, redução de animações e padronização dos componentes. Terminal, previsto na seção 7.3, segue pendente. Validar isolamento entre aparelhos, teclado, zoom de 200%, largura de 390 px e cores da PWA instalada. Manter os mínimos de 4,5:1 para texto normal e 3:1 para controles.

---

### Etapa 11 · Adaptadores extras

**Base pronta** (`claude/varios-adaptadores`, migração 1070): anúncios, execução e protocolo separados por adaptador. Cada adaptador novo entra em `executableAdapters`, no registro do Bridge e em `talkbyte_device_allows`, conforme [REMOTE_PROTOCOL](REMOTE_PROTOCOL.md#vários-adaptadores-no-mesmo-computador-migração-1070).

**Objetivo.** Cursor e v0, e depois outras ferramentas, pelo mesmo contrato.

**Antes de codar.** Para cada ferramenta, confirmar na documentação oficial se existe interface não interativa, como é o login e se há custo. Sem interface oficial, a ferramenta fica na lista como "indisponível" com o motivo.

**Arquivos.** `apps/bridge/adapters/cursor.mjs`, `apps/bridge/adapters/v0.mjs`, `registry.mjs`, `docs/PROVIDER_CAPABILITIES.md`.

**Testes.** Contrato com frames sintéticos de cada ferramenta. Chave do v0 nunca no banco nem no log.

**Pronto quando.** Cada ferramenta nova entrou sem mudar os outros adaptadores e mostra só o que foi verificado.

---

### Etapa 12 · Auditoria final e release 1.0

**Objetivo.** Revisar tudo antes do 1.0.

**O que fazer.** Auditoria de segurança (acesso entre contas, workspaces e comunidades, IDOR, XSS, CSRF, SSRF no feed, replay e concessões, Bridge e vínculo), testes (cobertura das rotas novas, ensaio PostgreSQL de todas as escritas com permissão), desempenho em computador modesto (i5 antigo, 8 GB, HDD) e acessibilidade. Rodar Gitleaks, Semgrep, Trivy, OSV e `npm audit`. Corrigir o que for crítico e alto.

**Testes nativos (feitos pelo dono).** Instalar no Windows e no Linux reais, vincular um celular real e seguir o roteiro "pronto" da seção 1.

**Andamento.** Auditoria da parte web da `main` feita em 14/12/2026: ver [SECURITY_AUDIT.md](SECURITY_AUDIT.md) (7 achados corrigidos, nenhum crítico ou alto). Testes da etapa feitos: matriz de rotas (`tests/route-matrix.test.ts`) e ensaio PostgreSQL de 27 escritas com permissão (`tests/permission-writes-postgres.test.ts`), com o achado 7 (Baixa) corrigido. Acessibilidade por teclado feita (`tests/browser/keyboard.py`, `tests/a11y-static.test.ts`; falta leitor de tela real). Desempenho feito (SECURITY_AUDIT.md, "Desempenho · Etapa 12"): orçamento p95 em `tests/perf-budget.test.ts`, três consultas lentas reescritas, migração 1021 (índice do catálogo de comunidades) e estáticos com ETag e gzip. Faltam Bridge, medição em computador modesto, Trivy, OSV e o roteiro nativo.

**Pronto quando.** Nenhum achado crítico ou alto aberto, roteiro nativo aprovado pelo dono, e a release 1.0 preparada em rascunho. Publicar exige o sim do dono.

---

### Depois do 1.0 · Plugins do TalkByte para Claude e Codex

Só anotado. A ideia: um plugin para o Claude Code e um para o Codex que avisam o TalkByte direto de dentro da ferramenta (tarefa terminada, limite, pedido de aprovação). Não começar antes do 1.0.

---

## 9. Como o Codex e o Claude usam este plano

Cada prompt abaixo é para colar numa sessão nova do Codex ou do Claude Code no repositório `Zybyte0retr0/VibeSaaS`. Todos assumem as regras da seção 1. Escolha o modelo mais forte disponível para as etapas 1 a 3 e 12, e um nível médio para as demais.

**Regras que todo prompt inclui (cole no fim de cada um):**

> Leia antes: HANDOFF.md, CLAUDE.md e a etapa correspondente em docs/MASTER_PLAN.md. Um passo por vez. Depois de cada sub-etapa, rode npm run lint, npm run typecheck e npm test, mais os testes de navegador e PostgreSQL da etapa, e Gitleaks antes do commit. Commit e push na hora, PR em rascunho empilhado sobre o anterior. Atualize HANDOFF.md (Próximo Passo Exato), CLAUDE.md, docs/PROJECT_STATE.md, docs/CLAUDE_ROADMAP.md, CHANGELOG.md e marque a etapa como feita no MASTER_PLAN. Sem merge, sem force push, sem release, sem instaladores, sem .env, chaves ou dados pessoais. Use só dados fictícios. Se o limite estiver perto do fim, faça commit e push do que estiver pronto e escreva onde parou no HANDOFF. No fim, responda em português e curto: PR, branch, commits, testes, o que ficou pronto e o que falta.

**Etapa 1 · Workspaces**
> Termine a Parte C do TalkByte na branch product/workspaces-c (PR #49). Dados (1008) e acesso já estão prontos, não refaça. Faça a etapa 1 do docs/MASTER_PLAN.md e a etapa 3 (interface) do docs/WORKSPACES_PLAN.md: criar workspace com organização e #geral juntos, seletor com papel no trilho, painel de membros e convites com troca de papel e remoção com confirmação, e sair do workspace. Use só as variáveis de cor do style.css. Inclua o teste de navegador em 390 px, teclado e troca de workspace com SSE aberto.

**Etapa 2 · Gateway de IAs**
> Faça a etapa 2 do docs/MASTER_PLAN.md numa branch nova product/ai-gateway a partir da etapa anterior. Crie o contrato único de adaptador da seção 3.1, adapte o Ollama a ele e implemente a execução de texto do Claude Code e do Codex pelas interfaces oficiais (Claude Agent SDK ou CLI com saída JSON, e Codex App Server), com concessão de uso único, aprovação local, eventos com seq e cancelamento com estado. Migração 1010 com agent_connection. Não use endpoint não documentado, cookie ou token copiado. Testes reais de claude e codex ficam documentados para o computador do dono.

**Etapa 3 · Desktop e celular**
> Faça a etapa 3 do docs/MASTER_PLAN.md numa branch nova product/mobile-link. Vínculo do celular por código de uso único de 5 minutos com sim no desktop, tarefas e aprovações pelo celular presas à tentativa, revogação que corta streams na hora e computador sem porta aberta para a internet. Migração 1011. Teste em rede local e com navegador móvel emulado.

**Etapa 4 · Chat por IA**
> Faça a etapa 4 do docs/MASTER_PLAN.md numa branch nova product/agent-chats. Seção IAs na lateral com um chat por conexão, streaming, cartões de aprovação, botão de parar e histórico opcional com retenção. Migração 1012. Prove que duas IAs ao mesmo tempo nunca misturam respostas e que, com histórico desligado, nada vai para o banco.

**Etapa 5 · Avisos e notificações**
> Faça a etapa 5 do docs/MASTER_PLAN.md numa branch nova product/limit-notices. Passe os avisos de limite para o banco (migração 1013), com um aviso por retorno confirmado, rótulo diferente para lembrete estimado, notificação nativa no Electron, Notificações do navegador por consentimento e Web Push na PWA com chaves geradas localmente fora do Git. Notificação nunca leva texto de chat.

**Etapa 6 · Comunidades**
> Faça a etapa 6 do docs/MASTER_PLAN.md numa branch nova product/communities. Comunidades com tema, linguagem e idioma, catálogo, salas, papéis dono, moderador e membro, denúncia, bloqueio e antispam. Migração 1014. A "Dev com SI" (SI = superinteligência) deve poder ser criada pela tela, não por migração.

**Etapa 7 · Feed do X**
> Faça a etapa 7 do docs/MASTER_PLAN.md numa branch nova product/x-feed. Primeiro confirme na documentação oficial do X os escopos, limites e custo de ler a timeline, e registre em docs/FEED_INTEGRATIONS.md. Se ler a timeline tiver custo, pare e me avise antes de qualquer código. Sem custo, implemente OAuth 2.0 com PKCE usando o app do próprio usuário configurado localmente, token no cofre do sistema, aba X separada e desligada por padrão. Migração 1015.

**Etapa 8 · Feed próprio**
> Faça a etapa 8 do docs/MASTER_PLAN.md numa branch nova product/social-feed. Feed para devs com publicações, blocos de código, tópicos, curtidas, comentários, seguir, salvar, denúncia e moderação, paginação por cursor e limite por hora. Migração 1018. Não mexa no Feed RSS/Atom.

**Etapa 9 · Skills**
> Faça a etapa 9 do docs/MASTER_PLAN.md numa branch nova product/skills. Primeiro confirme na documentação oficial o formato de skill do Claude Code e do Codex. Catálogo com versões, licença obrigatória, hash SHA-256, compartilhamento e exportação para cada ferramenta. Migração 1017. Nada é executado.

**Etapa 10 · Temas**
> Faça a etapa 10 do docs/MASTER_PLAN.md (Temas 2). O Temas 1 do PR #49 já aplicou a paleta padrão. Crie os outros cinco temas da tabela 7.3 com as mesmas variáveis da seção 7.2, a tela Configurações → Aparência com Seguir o sistema e "só neste aparelho", a preferência na conta (próxima migração livre) e data-theme no HTML para não piscar. Estenda o teste de contraste do #49 para todos os temas. Se o Codex já tiver feito parte disso no #49, continue de onde parou.

**Etapa 11 · Adaptadores extras**
> Faça a etapa 11 do docs/MASTER_PLAN.md numa branch nova product/more-adapters. Para Cursor e v0, confirme na documentação oficial se há interface não interativa, como é o login e se há custo. Implemente só o que for oficial e sem custo, pelo contrato da seção 3.1. O que não der fica como indisponível com o motivo.

**Etapa 12 · Auditoria final**
> Faça a etapa 12 do docs/MASTER_PLAN.md numa branch nova audit/v1. Audite segurança, testes, desempenho e acessibilidade de todas as partes, rode Gitleaks, Semgrep, Trivy, OSV e npm audit, e corrija o que for crítico e alto, um achado por commit. Prepare a release 1.0 em rascunho sem publicar.

---

## 10. Decisões que dependem do dono

| # | Decisão | Por que importa | Sugestão |
| --- | --- | --- | --- |
| D1 | Juntar a pilha de 49 PRs na `main` | Cada etapa nova empilha mais um rascunho, e o risco de conflito cresce. O plano de integração está em docs/PR_INTEGRATION_PLAN.md | Juntar até o #48 antes da etapa 2 |
| D2 | Onde fica o servidor que o celular e o desktop alcançam | Sem ele, o celular só controla o computador na mesma rede | Começar com uma rede privada entre os seus aparelhos e decidir a nuvem depois, conferindo o custo antes |
| D3 | Guardar ou não o histórico dos chats de IA por padrão | Privacidade contra conveniência | Desligado por padrão, como está no plano |
| D4 | Pagar ou não a API do X | Ler a timeline pode exigir plano pago | Não pagar no 1.0 e deixar a aba desligada |
| D5 | Assinatura de código dos instaladores | Sem ela o Windows mostra alerta | Deixar para depois do 1.0 |

### Rust e peso do app (medido em 15/12/2026)

Linux x64: bundle 315,3 MB (Electron 75%), .deb 109,9 MB, RSS ~878 MB. Nenhum helper separado existe, então Rust não reduz peso hoje. A poda do PGlite no `stage.mjs` levou o bundle a 307,8 MB e o .deb a 107,6 MB. Reavaliar Rust só com helper nativo novo ou se o dono decidir trocar o Electron.
