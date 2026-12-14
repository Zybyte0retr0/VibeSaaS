# TalkByte · Especificação de produto

O TalkByte reúne comunicação e controle das IAs do usuário em um app para desenvolvedores, no estilo Slack e Discord. O TalkByte não tem IA própria. O usuário conecta as ferramentas que já usa no computador e pode controlá-las pelo chat do celular de onde estiver, desde que o computador esteja conectado e a operação seja autorizada. Os avisos de retorno de limites ficam separados das conversas privadas.

Este documento define o destino e os critérios de aceite. Consulte [estado técnico](PROJECT_STATE.md) para distinguir entregas e propostas. Primeiro resolver as gravações privilegiadas sob revogação. Seguir A–G em incrementos independentes, primeiro desktop Windows e Linux, depois celular. Manter PGlite, PostgreSQL opcional, SQL parametrizado, migrações versionadas em `apps/web/src/migration-plan.ts` e isolamento por conta e workspace. Os nomes de novos módulos e tabelas são propostas.

## A · Integrações, controle remoto e dois tipos de chat

### A1 · Conectar qualquer ferramenta compatível

1. Inventariar as interfaces oficiais no Bridge em `apps/bridge/adapters`. Definir um registro plugável por provedor com versão, autenticação, presença, modelos, operações, streaming, aprovação, cancelamento e origem das informações de limite. Priorizar Claude e Codex instalados, modelos locais e depois Cursor, Vercel v0 e outras ferramentas de programação. Uma interface ainda não autorizada permanece indisponível.
2. Associar a conexão a proprietário, dispositivo, workspace, provedor e instância. Armazenar somente metadados autorizados, versão e última confirmação. Credenciais permanecem com o usuário. O Bridge autentica o anúncio e o servidor valida o escopo. Negar recursos desconhecidos, duplicados, vencidos ou não anunciados.
3. Em Dispositivos e Integrações, oferecer conectar, diagnosticar, desconectar e revogar. Mostrar capacidades e limitações reais. Testar dois dispositivos com o mesmo provedor, contratos incompatíveis, revogação e dispositivo offline. Aceitar quando adicionar um adaptador não exigir mudar os demais e nenhuma operação indisponível puder ser disparada.

### A2 · Desktop primeiro, controle pelo celular depois

1. Evoluir `apps/bridge/desktop.mjs`, instaladores e painel web em `apps/web/src/views.ts`. O proprietário escolhe a ferramenta no computador. Parear por código temporário de uso único e conexão autenticada de saída. Vincular navegador móvel autenticado e computador à mesma conta. Usar HTTPS fora do loopback, sem expor o provedor local.
2. Reutilizar `agent-sessions.ts` e o protocolo do Bridge. Vincular tentativa a dispositivo, conexão, operação e modelo. Preservar autorização no computador, sandbox, prazo, cancelamento e revogação. Revalidar após reconexão, sem repetir uma geração incerta.
3. Validar instalação e atualização no Linux e Windows nativos. Depois testar PWA no celular em outra rede autorizada, envio, aprovação, resposta, perda de rede e interrupção. Aceitar somente com prova ponta a ponta. Reservar Windows e Ollama reais para o Claude Code Desktop.

### A3 · Um chat privado para cada IA

1. Definir um fio por conexão no backend com identificador estável, proprietário, workspace e cursor de eventos por tentativa. Uma IA em dois computadores gera dois destinos. Não persistir automaticamente prompts e respostas. Manter metadados mínimos de sessão e retenção documentada.
2. Na lista de chats, identificar IA, dispositivo e estado. No chat, exibir operação, aprovação, streaming e interrupção verificável. Revalidar acesso em cada envio, leitura e retomada SSE. Remover conteúdo volátil ao desconectar.
3. Testar duas IAs simultâneas, troca de workspace, reconexão e acesso cruzado. Aceitar se cada resposta chegar apenas ao chat correto, sem duplicação ou vazamento para a central de avisos.

### A4 · Sala compartilhada de limites e notificações

1. Criar em `apps/web/src` um fluxo de eventos de limite compartilhado pelas IAs do mesmo proprietário, separado dos chats privados. Registrar conexão, recurso, estado, ciclo, instante confirmado e cursor de leitura. Unicidade por conexão, recurso, ciclo e transição. Desconhecido é um estado válido.
2. Publicar “limite restabelecido” somente após transição confirmada por interface oficial. Horário estimado não comprova saldo. Sala somente para avisos com indicador de não lidos, marcar como lido e notificação do sistema por consentimento, sem conteúdo de chat.
3. Testar evento repetido, atrasado, vencido, outra conta, permissão de notificação negada e provedor sem sinal de cota. Aceitar um único evento por retorno comprovado, nunca uma mensagem privada ou um saldo inventado.

## B · Identidade e busca

1. Separar o identificador interno de três campos públicos em `account`. Manter UUID nas relações. Nome de usuário único por pessoa, canônico em minúsculas, com alfabeto e comprimento explícitos no cadastro. Índice único na forma normalizada. Apelido livre, repetível, escapado na saída. Código público único de exatamente 11 letras e algarismos com restrição de formato no banco e índice único. Não serve para autenticar.
2. Gerar o código com gerador criptográfico e amostragem uniforme por caractere, sem sequência derivada de conta ou horário. Repetir somente colisões da restrição do código, com limite e rollback. Migrar contas antigas em fases, validar o preenchimento antes de exigir campos obrigatórios e permitir escolha de nome sem expor endereço de contato.
3. Em cadastro e perfil, explicar os três campos. Mostrar apelido nas mensagens, nome de usuário nos resultados e o código copiável no perfil. Validar apelido no servidor com normalização Unicode, caixa, separadores e filtro de palavrões versionado, evitando falsos positivos por substrings. Aplicar também em edição.
4. Implementar busca por nome ou código em `server.ts` e módulo de identidade. Dar preferência à busca exata e permitir desambiguar entradas de 11 caracteres. Limitar consultas, respeitar visibilidade e retornar só perfil público. Testar corrida de cadastro, colisão forçada, apelidos iguais, grafias ofensivas disfarçadas, nomes legítimos e enumeração. Aceitar busca inequívoca sem revelar dados privados.

## C · Vários workspaces

1. Estender `auth.ts` e `collaboration.ts` sobre organização, associação, acesso e convites existentes. Permitir mais de um workspace próprio revisando a unicidade atual do proprietário em migração compatível. Preservar papéis por espaço e guardar preferência de seleção por conta.
2. Em `views.ts`, oferecer criar, alternar e sair da própria empresa, outra empresa ou espaço de clientes. Encerrar streams anteriores e reiniciar cursores por escopo. Toda rota revalida a associação.
3. Testar proprietário de dois espaços, membro e convidado em outros, remoção simultânea, URL adulterada e reinício. Aceitar se a troca mantiver permissões e separar canais, conversas, dispositivos e avisos.

## D · Comunidades

1. Criar módulo de comunidades com nome, tema, linguagem, visibilidade, associação, papel e vínculo com sala moderada. Oferecer “Dev com SI”, onde SI significa superinteligência. Criar por ação autorizada, sem importar base inicial.
2. Entregar catálogo, entrar, sair, bate-papo, moderação, denúncia e bloqueio. Reusar paginação e SSE com regras próprias de participação. Separar comunidades de workspaces corporativos.
3. Testar exclusão de membro durante leitura e escrita, escopo privado, spam e moderação. Aceitar quando tema e linguagem forem visíveis e somente participantes habilitados enviarem mensagens.

## E · Feed social do TalkByte

1. Criar módulo social separado do RSS/Atom existente e do X. Modelar publicação, autor, tema, visibilidade, comentário, denúncia e exclusão. Temas incluem IA, tecnologia, SI, AGI, programação, carreira de dev e criação de SaaS.
2. Entregar aba TalkByte com edição, conversa, filtros e paginação por cursor. Bloquear HTML ativo, aplicar limites, moderação e visibilidade por consulta. Não republicar conversa privada.
3. Testar isolamento, remoção, moderação, conteúdo malicioso e paginação concorrente. Aceitar quando usuários autorizados puderem publicar e conversar sem misturar origens.

## F · Repertório de skills

1. Modelar skill personalizada com autor, versão, licença, conteúdo, hash, ferramentas compatíveis, escopo e revisão. Separar publicação de instalação. Não executar instruções, hooks ou scripts automaticamente.
2. Criar catálogo pesquisável com detalhes, comparação de versões, compartilhamento e exportação para Claude e Codex mediante revisão. Registrar revogação, autorização de acesso e riscos.
3. Testar alteração de hash, falta de licença, conteúdo inseguro e acesso entre contas. Aceitar quando o destinatário puder revisar e obter a versão exata autorizada sem execução implícita.

## G · Feed do X

1. Confirmar documentação, escopos, termos, custos e limites oficiais. Documentar configuração privada do usuário e retorno OAuth. Vincular conta externa por identificador opaco, referência segura à autorização e cursor. Nunca solicitar senha ou cookies.
2. Criar aba X independente com conectar, sincronizar, renovar, desconectar e excluir dados. Exigir OAuth com estado e PKCE quando suportado, permissões mínimas e paginação limitada. Sem plano autorizado, manter a conexão desabilitada.
3. Testar contratos sintéticos, estado inválido, expiração, revogação, isolamento e limite de chamadas. Aceitar integração real só após validação autorizada sem custo adicional. Preservar a aba social própria em caso de falha externa.

## Experiência visual e revisão

1. Em `apps/web/public/style.css` e nas telas do servidor, consolidar tipografia, hierarquia, espaçamento, contraste e estados de foco. Tema padrão com base preta, texto branco, amarelo em ações e foco, vermelho na marca e nos avisos. Usar tokens semânticos em todos os componentes. Garantir contraste de 4,5:1 para texto normal e 3:1 para foco e limites de controles. Separar visualmente chats, avisos e os dois feeds. O [tema](THEMES.md) é escolhido em Configurações e salvo por conta. Login, inicialização e página offline usam o padrão sem identificar a conta.
2. Primeiro navegação desktop por teclado e leitor de tela. Depois layout compacto, alvos de toque, reconexão e avisos móveis. Exibir carregamento, vazio, indisponibilidade e erro sem simular sucesso. Não armazenar páginas autenticadas em cache público.
3. Verificar contraste, zoom, responsividade e navegação completa. Após A–G, auditar segurança, testes e qualidade, corrigir problemas com regressões e registrar limites. Cada entrega exige evidência sanitizada e atualização dos documentos de continuidade.

## Somente depois do produto pronto

Anotar plugins do TalkByte para Claude e Codex. Não iniciar implementação agora.
