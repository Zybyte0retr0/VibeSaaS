# Alterações

## 0.1.0-preview.4 · 2026-12-12

- A conversa ocupa a altura da janela. A lateral e o histórico rolam separadamente, com navegação por teclado, menu móvel, indicadores de novas mensagens, agrupamento por autor e destaque de menções.
- O Feed separa a leitura da gestão de fontes RSS e Atom. Favoritar não recarrega a página. Importações inválidas permitem corrigir o XML e tentar de novo.
- Dispositivos mostra o código agrupado, cópia, prazo do servidor, acompanhamento do pareamento e confirmação de revogação. A prévia local mantém a restrição a conexões externas.
- Regressões verificadas no Chromium com listas longas e zoom de 125%. Testes nativos dos instaladores pendentes.

## 0.1.0-preview.2 · 2026-12-12

Os PRs #28 a #40 cobrem a preparação e a documentação desta prévia. Os PRs #28 a #37 incluem melhorias no PostgreSQL, nas permissões e na execução local. O PR #38 gerou os instaladores. Os PRs #39 e #40 documentam a instalação e os testes após a publicação.

O [pré-lançamento privado](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.2) saiu do PR #38, commit `00e7962`, após a [execução 48943922284](https://github.com/Zybyte0retr0/VibeSaaS/actions/runs/48943922284). O Actions gerou o instalador para Windows (`.exe`), os pacotes para Linux (`.deb` e AppImage) e `SHA256SUMS.txt`. É uma versão de teste sem assinatura. O SmartScreen vai alertar. A instalação nativa ainda precisa de teste.

A execução 48943655900 falhou no Windows pela ausência de unzip. Agora o Windows extrai o ZIP com Expand-Archive após a validação SHA-256. O Linux mantém unzip. A CI passou e os hashes dos três anexos conferem com o manifesto do Actions. Os testes de servidor isolado não cobrem a instalação nos sistemas nativos.

## Instaladores · Preview 2

Electron com Node embutido, NSIS por usuário e Linux x64 em Debian e AppImage. Builds em .github/workflows/desktop.yml no PR desktop/preview-installers. Sem assinatura. O SmartScreen vai alertar. Confira a origem e o SHA-256. Dados do Windows em %APPDATA%/TalkByte. Não execute com privilégios elevados.

## Cadastro · Nome de exibição

Rótulo do apelido no cadastro restaurado como Nome de exibição (apelido), mantendo o nome acessível aos leitores de tela e a identificação do campo original.

## Desktop · Primeira execução privada

O servidor desktop usa o diretório TalkByte no perfil de dados do usuário, banco PGlite e porta dinâmica em loopback. Cada execução exige uma credencial efêmera injetada pelo processo da janela. B a G pausadas.

## B · Checkpoint de identidade

Migração 1006, apelido, usuário único e código público de 11 caracteres. Cadastro, edição e busca exata com descoberta opcional. Etapa B pausada por prioridade do instalador.

## A · Conversas de IA e avisos

Registro local de adaptadores e conversas privadas por dispositivo e modelo. A sala de limites recebe sinais do Bridge e notifica por consentimento na página. Sem cota real integrada, execução v2 apenas Ollama. O texto continua volátil.

## Em revisão — Convites e remoções com sessão válida

- Convites e remoções travam e revalidam a sessão na transação. Se o convite vencer na fila, a associação é revertida.

## Em revisão — Especificação de produto

- Registrados fluxos, modelos de dados propostos e critérios de aceite em [PRODUCT_SPEC](docs/PRODUCT_SPEC.md).

## Em revisão — Criação de canais sob revogação

- A criação de canais trava sessão e associação antes de confirmar o papel de proprietário ou administrador na inserção.

## Em revisão — Autorização em conversas diretas

- Abertura e envio de mensagens diretas validam a sessão do autor, travam associações por ordem de conta e conferem validade na escrita. O envio trava também a conversa.

## Em revisão — Sessão na escrita de canal

- Mensagens de canal e respostas travam a sessão do autor antes da associação e conferem a validade no INSERT após as esperas.

## Em revisão — PostgreSQL local

- Pool opcional por socket privado, com fila limitada, HTTP 503 em indisponibilidade e ensaio de carga e recuperação. PGlite permanece padrão.

As prévias seguem a v0.1.0-preview.1. As datas correspondem à abertura dos PRs em UTC.

## v0.1.0-preview.7 — 12/12/2026 — Recusa de acesso em REPEATABLE READ · [PR #24](https://github.com/Zybyte0retr0/VibeSaaS/pull/24)

- **Atualização** — As travas de sessão e associação identificam o erro de serialização `40001`.
- **Correção** — Após o rollback, a disputa com uma revogação retorna a recusa habitual de acesso e evita o erro HTTP 500. A ordem das travas foi mantida.
- **Testes** — Oito testes passaram no PostgreSQL 17.6, incluindo as disputas em `READ COMMITTED` e `REPEATABLE READ`.
- **CI (CRITICAL-14)** — A verificação confirmou que o workflow já usava apenas `contents: read`, actions fixadas por SHA completo e `npm ci` com o lockfile.

## v0.1.0-preview.6 — 12/12/2026 — Rollback e canais simultâneos · [PR #23](https://github.com/Zybyte0retr0/VibeSaaS/pull/23)

- **Atualização** — Dois testes cobrem a retomada após rollback e a gravação simultânea em canais distintos do mesmo membro.
- **Correção** — A cobertura agora verifica que o rollback libera o próximo escritor sem emitir o evento revertido e que outro canal pode confirmar sua escrita enquanto a primeira transação permanece aberta. O código de produção permaneceu intacto.
- **Testes** — Os sete testes passaram duas vezes no PostgreSQL 17.6 isolado. A suíte local teve 47 aprovações.

## v0.1.0-preview.5 — 12/12/2026 — Ordem das mensagens no SSE · [PR #22](https://github.com/Zybyte0retr0/VibeSaaS/pull/22)

- **Atualização** — O envio trava a associação e depois o canal autorizado antes de gerar o ID da mensagem.
- **Correção** — Escritas no mesmo canal aguardam a confirmação anterior. Isso impede que o cursor SSE avance além de uma mensagem ainda pendente.
- **Testes** — O controle sem trava reproduziu a perda. Cinco testes passaram em cada uma de duas instâncias PostgreSQL 17.6, incluindo a retomada pelo leitor de produção.

## v0.1.0-preview.4 — 12/12/2026 — CRITICAL-10 · Revogação de acesso · [PR #21](https://github.com/Zybyte0retr0/VibeSaaS/pull/21)

- **Atualização** — O envio de mensagens de canal trava a associação com `FOR SHARE` na transação de escrita.
- **Correção** — Se a remoção do membro for confirmada primeiro, o canal rejeita a mensagem. Se a escrita obtiver a trava primeiro, a revogação aguarda sua confirmação.
- **Testes** — 50 testes passaram com PostgreSQL 16.15 habilitado. Conexões independentes verificaram as duas ordens em canais, threads e Projects, além do isolamento entre workspaces.

## v0.1.0-preview.3 — 12/12/2026 — CRITICAL-01 · Integração dos checkpoints · [PR #20](https://github.com/Zybyte0retr0/VibeSaaS/pull/20)

- **Atualização** — A composição reuniu instalação, threads, PWA, Projects, privacidade e CI, além do inventário parcial.
- **Correção** — O plano comum de migrações aplica 1003 e 1004 onde faltavam e preserva 1005. Uma trava evita colisões na inicialização simultânea. A validação de origem dos formulários foi unificada.
- **Testes** — Passaram 47 testes Node e seis Python. A validação cobriu três esquemas PGlite e inicialização concorrente, atualização, reaplicação e restauração no PostgreSQL 17.6.

## v0.1.0-preview.2 — 11/12/2026 — CRITICAL-09 e CRITICAL-13 · Execução remota de texto · [PR #19](https://github.com/Zybyte0retr0/VibeSaaS/pull/19)

- **Atualização** — Além da aprovação local, o Bridge exige uma concessão de uso único vinculada à sessão, dispositivo, operação e modelo. Backend e Bridge devem ser atualizados juntos.
- **Correção** — O Bridge reconfirma a autorização após consumir a concessão e exige origem local no Ollama. Aliases remotos, metadados ambíguos e falhas de consulta bloqueiam o envio.
- **Testes** — A CRITICAL-09 registrou 36 testes aprovados, incluindo concorrência, expiração, revogação e reinício. A CRITICAL-13 registrou 41, com nenhuma chamada nos cenários bloqueados e uma chamada local controlada. A interrupção de inferência real permanece sem comprovação.

## Em revisão · protocolo v7.2

- Bridge exige decisão local afirmativa e estado remoto vigente antes de entregar texto ao provedor. Auditoria distingue cancelamento antes do despacho.
- Cadastro, logout e login por formulário nativo funcionam com a verificação estrita da origem.
- Diagnósticos de Ollama, negociação stdio do Codex e medição de inicialização do banco disponíveis para validação local.

## Em desenvolvimento

- Importação manual de Atom, filtro por categoria e exportação privada de favoritos.

- Gestão de fontes RSS, histórico, busca, paginação e favoritos privados.
- Convites de uso único com expiração e revogação. Papéis e isolamento de workspaces compartilhados.
- Entrega de mensagens por SSE e encerramento de conexões após perda de autorização.
- Bridge local com código de pareamento, heartbeat e revogação pelo proprietário. Solicitações de atividade com decisão local, prazo e cancelamento.
- Migrações numeradas, pacote privado multiplataforma e cobertura HTTP para colaboração e dispositivos.
- Sessões de diagnóstico do Bridge com aprovação, histórico SSE, cancelamento e revogação ativa.
- Feed privado com importação manual de RSS, validação de XML e deduplicação por conta.
- Adaptador Ollama experimental com detecção, aprovação local de uso único e streaming de texto limitado.
- Geração remota experimental com aprovação local, resposta via SSE e aborto do transporte após cancelamento ou revogação.
- Execução da suíte a partir dos fontes TypeScript da branch corrente, sem descobrir arquivos residuais em dist.
- Auditoria durável de sessões remotas, transições atômicas e recuperação após reinício, com conteúdo privado em memória.
