# Matriz funcional · ciclo da Preview 5

A classificação descreve o TalkByte. A validação vale para os fluxos exercitados, sem inferir suporte a todos os sistemas. A coluna parcial identifica limites observáveis. B a G continuam pausadas.

| Área | Recursos | Estado | Evidência e limite |
| --- | --- | --- | --- |
| Conta | Cadastro, login, logout | Implementado e validado | `tests/browser/auth_forms.py` e `tests/desktop.test.ts`, inclusive persistência |
| Conta | Perfil, avatar, busca de pessoas | Implementado parcialmente | `identity.ts`, `profilePage` e `avatar` em `views.ts`. Iniciais e busca opcional. Sem foto personalizada. Identidade B pausada |
| Conta | Disponibilidade pessoal | Ausente | Conexão SSE e último contato de dispositivo não indicam presença humana |
| Contatos | Diretório de contatos | Implementado parcialmente | `direct.ts` lista membros permitidos, sem amizade bilateral |
| Contatos | Mensagens diretas individuais | Implementado e validado | `workspace.test.ts` cobre privacidade, paginação e revogação |
| Contatos | Grupos privados ad hoc | Ausente | Canais de workspace não substituem grupos com ACL própria |
| Espaços | Criação e troca de espaços | Implementado parcialmente | Cadastro cria um workspace, convite adiciona acesso. Criação adicional livre aguarda C |
| Espaços | Canais, convites, cargos e permissões | Implementado e validado | `auth.ts`, `messages.ts`, `collaboration.ts` e testes com papéis e remoção |
| Espaços | Categorias e administração de canais | Implementado parcialmente | Agrupamento visual por prefixo e criação conforme papel. Faltam categorias persistentes, edição e arquivamento |
| Mensagens | Texto, respostas, histórico e eventos | Implementado e validado | `live.ts`, `threads.ts`, `workspace.test.ts`. Cursor SSE e autorização |
| Mensagens | Menções, não lidas, formatação e blocos de código | Implementado parcialmente | `live.js` apresenta texto seguro e blocos delimitados. Destaque visual e leitura por aba. Sem resolução de menções ou sincronização global |
| Mensagens | Pesquisa nas mensagens (canal, thread e conversa direta) | Feita (1037); comunidades fora |
| Mensagens | Reações | Ausente | Filtros de fontes e busca de membros têm outros escopos |
| Mensagens | Anexos | Dependente de infraestrutura adicional | Requer isolamento, quotas, inspeção de conteúdo, expiração e autorização por download |
| Tempo real | Voz, seleção de microfone e saída, silêncio | Dependente de infraestrutura adicional | Avaliar sinalização autenticada, WebRTC, consentimento, TURN, limites de custo e política de retenção antes de prototipar |
| Tempo real | Vídeo, câmera, compartilhamento de janela ou tela | Fora do escopo atual | Exigem revisão de captura, seleção explícita, indicadores, revogação imediata e isolamento. Sem ativação de permissões nesta entrega |
| Notificações | Alertas | Implementado parcialmente | `limits.js`, `agent-notices.ts`, `live.js`. Avisos de limites e mensagens novas na interface |
| Notificações | Aviso de menção, silenciar canal ou espaço, preferências gerais | Ausente | Definir consentimento, privacidade na tela bloqueada e regras por conta antes de push |
| Administração | Moderação | Implementado parcialmente | Revoga convites, membros e dispositivos. Faltam denúncias e trilha de moderação de conteúdo |
| Diferenciais | Feed privado RSS e Atom | Implementado e validado | `feed.ts`, testes de isolamento, favoritos, filtros, deduplicação e nova tentativa. Sem mídia externa automática |
| Diferenciais | Bridge, controle de IA e integrações locais | Implementado parcialmente | `bridge.ts`, `agent-sessions.ts`, `apps/bridge/adapters`. Aprovação e revogação exercitadas com transporte de teste. Inferência real e integração externa no desktop têm validações separadas |

## Ordem recomendada

1. Validar instalação, atualização, retirada e recuperação em Windows e Linux. Validar alertas de acessibilidade com leitor de tela.
2. Projetar cursores de leitura por conta e conversa, respeitando isolamento, ordem de commit e revogação. Priorizar busca autorizada de mensagens antes de notificações externas.
3. Retomar funcionalidades pausadas apenas conforme decisão do proprietário. Dimensionar anexos e mídia em revisões próprias.
