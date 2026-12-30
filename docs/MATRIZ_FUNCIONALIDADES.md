# Matriz funcional · `main` em 22/12/2026

A classificação descreve o TalkByte. A validação vale para os fluxos exercitados, sem inferir suporte a todos os sistemas. A coluna parcial identifica limites observáveis.

| Área | Recursos | Estado | Evidência e limite |
| --- | --- | --- | --- |
| Conta | Cadastro, login, logout, 2FA e passkeys | Implementado e validado | `tests/browser/auth_forms.py`, `tests/login-two-factor.test.ts`, `tests/passkeys.test.ts` e `tests/desktop.test.ts`. Sem recuperação de conta por e-mail |
| Conta | Perfil, avatar, busca de pessoas | Implementado parcialmente | `identity.ts`, `devprofile.ts` e `photos.ts`. Foto de perfil (inclusive GIF, animado só na ligação) e busca opcional |
| Conta | Disponibilidade pessoal | Implementado parcialmente | `presence.ts`: online e digitando, com opção de ficar oculto |
| Conta | Status personalizado | Implementado e validado | `status.ts`, `tests/status.test.ts`. Emoji de lista fechada, 80 caracteres e prazo |
| Mensagens | Silenciar, salvar para depois e marcar como não lida | Implementado e validado | `mutes.ts`, `saved.ts`, `read-state.ts` e testes. Canais, threads (só salvar) e diretas; comunidades fora |
| Navegação | "Ir para…" (Ctrl+K) | Implementado e validado | `goto.ts`, `tests/goto.test.ts`, `tests/browser/slack_discord.py`. Exige JavaScript |
| Contatos | Diretório de contatos | Implementado parcialmente | `direct.ts` lista membros permitidos, sem amizade bilateral |
| Contatos | Mensagens diretas individuais | Implementado e validado | `workspace.test.ts` cobre privacidade, paginação e revogação |
| Contatos | Grupos privados ad hoc | Ausente | Canais de workspace não substituem grupos com ACL própria |
| Espaços | Criação e troca de espaços | Implementado e validado | `workspaces.ts` e `tests/workspaces.test.ts` |
| Espaços | Canais, convites, cargos e permissões | Implementado e validado | `auth.ts`, `messages.ts`, `collaboration.ts` e testes com papéis e remoção |
| Espaços | Categorias e administração de canais | Implementado parcialmente | Agrupamento visual por prefixo e criação conforme papel. Faltam categorias persistentes, edição e arquivamento |
| Mensagens | Texto, respostas, histórico e eventos | Implementado e validado | `live.ts`, `threads.ts`, `workspace.test.ts`. Cursor SSE e autorização |
| Mensagens | Menções, não lidas, formatação e blocos de código | Implementado parcialmente | `live.js` apresenta texto seguro e blocos delimitados. Destaque visual e leitura por aba. Sem resolução de menções ou sincronização global |
| Mensagens | Pesquisa nas mensagens (canal, thread e conversa direta) | Implementado e validado | Migração 1037, `tests/message-search.test.ts`. Comunidades fora |
| Mensagens | Reações, edição, exclusão e fixados | Implementado e validado | `reactions.ts`, `message-edit.ts`, `pins.ts` e testes |
| Mensagens | Anexos | Dependente de infraestrutura adicional | Requer isolamento, quotas, inspeção de conteúdo, expiração e autorização por download |
| Tempo real | Voz, seleção de microfone e saída, silêncio | Implementado parcialmente | `calls.ts`, `tests/calls.test.ts` e `tests/browser/voice_call.py`. Canal e conversa direta, 6 pessoas, sem gravação. Sem TURN próprio, sem Comunidades; Windows, celular e redes diferentes não testados |
| Tempo real | Vídeo, câmera, compartilhamento de janela ou tela | Fora do escopo atual | Exigem revisão de captura, seleção explícita, indicadores, revogação imediata e isolamento. Sem ativação de permissões nesta entrega |
| Notificações | Alertas | Implementado parcialmente | `limits.js`, `agent-notices.ts`, `live.js`. Avisos de limites e mensagens novas na interface |
| Notificações | Aviso de menção, silenciar canal ou espaço, preferências gerais | Implementado parcialmente | Preferências por tipo de aviso de IA e Web Push opcional (`TALKBYTE_WEB_PUSH=1`), sem teste com serviço real. Sem menções nem silenciar canal |
| Administração | Moderação | Implementado parcialmente | Revoga convites, membros e dispositivos. Denúncias em Feed, perfis, skills e comunidades |
| Diferenciais | Feed privado RSS e Atom | Implementado e validado | `feed.ts`, testes de isolamento, favoritos, filtros, deduplicação e nova tentativa. Sem mídia externa automática |
| Diferenciais | Bridge, controle de IA e integrações locais | Implementado parcialmente | `bridge.ts`, `agent-sessions.ts`, `apps/bridge/adapters`. Aprovação e revogação exercitadas com transporte de teste. Inferência real e integração externa no desktop têm validações separadas |
| Comunidades | Salas, fios, reações e moderação | Implementado e validado | `communities.ts` e testes `communities*.test.ts` |
| Diferenciais | Publicações do Feed e catálogo de skills | Implementado e validado | `posts.ts`, `skills.ts` e testes |

A ordem do que falta está no [roadmap](ROADMAP.md) e no [plano mestre](MASTER_PLAN.md).
