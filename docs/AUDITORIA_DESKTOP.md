# Auditoria desktop · 12 de dezembro de 2026

Base verificada no GitHub privado em 12/12. O [PR #43](https://github.com/Zybyte0retr0/VibeSaaS/pull/43) em rascunho sobre `desktop/preview-3`, a branch `desktop/preview-4` e a [Preview 4](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.4) apontavam para `77206a3`. As verificações de qualidade, Linux, Windows e preparação da versão passaram. O fluxo do #38 já evoluiu para conferir os anexos baixados. A instalação gráfica continua uma verificação separada.

## Evidências e prioridades

| Prioridade | Observação da Preview 4 | Decisão para a Preview 5 |
| --- | --- | --- |
| P0 | Em pasta descartável, duas chamadas a `startDesktop` abriram simultaneamente o mesmo PGlite. O bloqueio de instância do Electron protege a aplicação normal. O servidor de desenvolvimento também pode acessar o perfil no Windows. | Reservar o diretório físico antes de abrir o banco e manter a reserva até fechar. Testar concorrência, aliases, falha e reabertura. |
| P0 | `scripts/desktop/main.mjs` aguardava banco e servidor antes de exibir a janela, sem limite para abertura ou carregamento. O fechamento durante a abertura podia sair sem aguardar o banco. | Mostrar etapa e versão, separar o trabalho do banco da janela, limitar esperas e oferecer recuperação sem reexecutar gravações. |
| P0 | A porta efêmera, o segredo efêmero da janela e o bloqueio de acesso externo já existiam. A Preview 4 separou as rolagens. | Preservar os controles. Estressar a interface com 100 canais, nomes extensos, mensagens e zoom. |
| P1 | NSIS instalava por usuário em diretório versionado sem desinstalador. DEB usa o gerenciador de pacotes. Não há atualização automática. | Manter atualização manual, separar remoção e dados do perfil e preservar versões anteriores. |
| P1 | A prévia já agrupava mensagens e permitia a importação privada. Blocos de código eram texto comum e menções dentro deles recebiam destaque. Pareamento externo indisponível no desktop isolado. | Facilitar a leitura de código, organizar canais, esclarecer a origem do Feed e os requisitos do Bridge. |

## Limites da comparação

A referência fornecida descreve distribuição, inicialização incompleta e remoção do cliente de terceiros. Não foi possível determinar a causa inicial do erro de atualização nem observar chat autenticado. Não se inferiu uso de bibliotecas, módulos ativos ou linguagem a partir de nomes e heurísticas. Não foram importados artefatos, fontes, instaladores, dados de perfil ou relatórios brutos.

O TalkByte mantém Electron, backend Node local, PGlite, SSE e Bridge separado. Avisos, verificação ortográfica do ambiente e utilitários não justificam outro sistema de módulos. Não há necessidade demonstrada de codec ou compressão próprios. Consulte a [matriz](MATRIZ_FUNCIONALIDADES.md) e os [ensaios](TESTES_DESKTOP.md).

## Situação conferida em 14/12/2026

**Corrigidos**: PGlite aberto duas vezes (`apps/web/src/profile-lock.ts`, `tests/desktop.test.ts` passa), janela sem limite de abertura (`scripts/desktop/main.mjs:112`), NSIS sem desinstalador (`scripts/desktop/windows.nsi`, seção Uninstall), menções em blocos de código (`apps/web/public/live.js`, blocos tratados à parte) e o `ERR_ABORTED` da Preview 6 (`1ae95fa`). Resta a validação nativa no Windows e no Linux, que depende do dono.
