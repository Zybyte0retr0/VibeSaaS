# >_TalkByte · Manual do Claude Code Desktop

## Retomada em 12/12/2026 · Preview 5

Consulte o [teste de rolagem e leitura](HANDOFF.md#preview-5--rolagem-e-leitura) e reproduza a instalação nativa com a [Preview 5](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.5) depois de conferir a tag e os anexos. A base do teste é o PR #44 em `7db4c84`.

A [Preview 4](https://github.com/Zybyte0retr0/VibeSaaS/releases/tag/v0.1.0-preview.4) corresponde ao [PR #43](https://github.com/Zybyte0retr0/VibeSaaS/pull/43), commit `77206a3`. Consulte as [notas de atualização](CHANGELOG.md) e o [roteiro de aceitação no Windows](HANDOFF.md#roteiro-de-aceitação-no-windows). O antigo guia do PR #40 descrevia a Preview 2.

Baixe em uma pasta nova com `gh release download v0.1.0-preview.5 -R Zybyte0retr0/VibeSaaS --dir preview5`. No PowerShell, entre em `preview5` e compare `Get-FileHash .\*.exe -Algorithm SHA256` com o manifesto e as notas da versão. No Linux, entre na mesma pasta e rode `sha256sum -c SHA256SUMS.txt` com os quatro anexos presentes. Em caso de divergência, pare.

No Desktop, instale primeiro no Windows como usuário comum sem Node pré-instalado. Em perfil de teste, confira cadastro, login, canal, mensagem direta e logout. Feche e reabra sem rede, com a porta 3000 ocupada. Confira o histórico e o banco em `%APPDATA%\TalkByte\postgres`. Repita no Linux com DEB e AppImage. Registre só resultados sanitizados. Não recrie a tag nem republique a prévia. B a G continuam pausadas.

## Como reproduzir o empacotamento histórico da Preview 2

Use o commit da tag `v0.1.0-preview.2` como referência e consulte `gh run view 48943922284`. Em checkout limpo, execute `npm ci --ignore-scripts` e `npm run build` com Node 24. Siga a matriz de `.github/workflows/desktop.yml` para verificar o SHA-256 do Electron x64 e extraí-lo em `bundle` (Expand-Archive no Windows, unzip no Linux). Execute `node scripts/desktop/stage.mjs`. No Windows, renomeie `bundle/electron.exe` para `TalkByte.exe` e execute `makensis scripts/desktop/windows.nsi`. No Linux, rode `mv bundle/electron bundle/talkbyte && bash scripts/desktop/linux.sh`. Os instaladores saem em `packages`. Trabalhe fora de qualquer checkout com dados privados e não adicione arquivos gerados ao Git.

Na Preview 2, a automação estava limitada à branch do PR #38 e a criação do rascunho está vinculada a esse PR. Para outra versão, adapte a condição e os identificadores de versão antes de rodar. Não reexecute a criação do rascunho da tag já publicada.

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

## [Direção de produto](docs/PRODUCT_SPEC.md)

Seguir em ordem A–G após as proteções de convites e remoções. O usuário traz as próprias IAs. Adaptadores plugáveis para Claude, Codex, modelos locais, Cursor, v0 e outros, chat por conexão e sala separada de notificações de limites. Windows e Linux antes do celular. Em seguida identidade (nome único, apelido moderado, código alfanumérico único de 11 caracteres e busca), múltiplos workspaces, comunidades como Dev com SI, rede social de devs, skills compartilhadas e aba X oficial. Refinar acessibilidade e visual a cada passo. Ao final auditar segurança, testes e qualidade. Plugins somente após o produto pronto.

Nunca versionar dados brutos, conjuntos de dados ou cargas iniciais, dumps, saídas de testes de carga, logs, dados pessoais ou material de autenticação. Somente código, testes com pequenas fixtures sintéticas e documentação. Não apagar material anterior. Comunicar o arquivo, branch e PR se encontrado.

Leia [HANDOFF.md](HANDOFF.md) primeiro. Confira `git status -sb`, `git log -1` e a base do PR. Siga [AGENTS.md](AGENTS.md) e consulte somente as partes necessárias do [estado técnico](docs/PROJECT_STATE.md), da [fila](docs/CLAUDE_ROADMAP.md) e dos contratos relacionados. Preserve mudanças locais. Execute uma tarefa supervisionada por vez.

## Arquitetura e convenções

Comunicação empresarial, Feed privado e controle autorizado de IA. Preserve a interface preta, cinza e verde, foco visível, acessibilidade e baixo consumo. Use Node.js 24, módulos ES, TypeScript estrito com imports locais explícitos e JavaScript nativo no navegador. Evite dependências desnecessárias.

- `apps/web/src` contém servidor HTTP, HTML, autenticação e persistência. `apps/web/public` recebe eventos SSE. Escape HTML, use nós de texto e valide cursores e acesso em cada retomada.
- `auth.ts` usa scrypt com sal e hash dos tokens de sessão. Preserve cookies protegidos e validação de origem. Confira associação atual ao workspace, papel, propriedade e escopo no backend. Mensagens privadas exigem participantes autorizados.
- `database.ts` abre PGlite com um processo por banco. Ao abrir, aplica migrações pendentes sob bloqueio transacional e interrompe gerações ativas. Use SQL parametrizado. Registre versões inéditas em `apps/web/src/migration-plan.ts`, usado pelo runtime e pela verificação PostgreSQL. Preserve 1003 (threads), 1004 (Projects) e 1005 (concessão). Aplique versões ausentes mesmo abaixo da maior já instalada. Valide instalação e reabertura com banco temporário. Para PostgreSQL descartável, execute duas vezes o [ensaio de esquema](docs/POSTGRES_COMPATIBILITY.md). Escritas que dependem de associação travam `membership` com `FOR SHARE` na mesma transação antes de checar o acesso e exigem `READ COMMITTED`. Teste-as com o ensaio de concorrência (`TALKBYTE_PG_PSQL`).
- `apps/bridge` mantém a conexão de saída e a identidade local. Remote Control separa diagnóstico e geração. Preserve o [protocolo v2 de texto](docs/REMOTE_PROTOCOL.md), aprovação local explícita, concessão de uso único e consulta após o despacho. Falha de autorização impede o envio. Interromper HTTP não comprova parada do modelo. Atualize cliente e servidor juntos.
- O Universal AI Gateway anuncia somente [capacidades verificadas](docs/PROVIDER_CAPABILITIES.md). Acesso de agentes a projetos, ferramentas e execução arbitrária ficam desabilitados. O módulo de dados Projects ainda não tem rotas. Preserve sandbox e permissões nativas. RSS/Atom usam saxes e importação manual. Mantenha a busca externa desativada até revisão de rede.

O pool PostgreSQL opcional é local e de processo único. Veja [configuração e ensaio](docs/POSTGRES_COMPATIBILITY.md). Preserve os limites de espera e nunca repita escritas de resultado incerto.

Mensagens de canal e respostas travam a sessão do autor antes da associação e conferem a validade no INSERT após as esperas.

Abertura e envio de mensagens diretas validam a sessão do autor, travam associações por ordem de conta e conferem validade na escrita. O envio trava também a conversa.

A criação de canais trava sessão e associação antes de confirmar o papel de proprietário ou administrador na inserção.

Convites e remoções travam e revalidam a sessão na transação. Se o convite vencer na fila, a associação é revertida.

## Instalar e verificar

Com Git e Node.js 24 instalados, execute na raiz do clone ou da pasta extraída, um comando por vez.

```sh
npm ci
npm run lint
npm run typecheck
npm run build
npm test
npm run dev
```

O último comando inicia o servidor de desenvolvimento. Use `npm start` após o build para executar o compilado. Os testes usam `node:test`, dados sintéticos e bancos temporários. Para o Bridge use [instalação](docs/BRIDGE_INSTALLATION.md), `node apps/bridge/desktop.mjs doctor` e [teste local](docs/BRIDGE_LOCAL_TESTING.md). Para configuração privada consulte [PRIVATE_SETUP](docs/PRIVATE_SETUP.md).

## Segurança e conclusão

GitHub privado. Nunca publique variantes de arquivos de ambiente, credenciais, informações pessoais, bancos, logs, backups ou configurações locais. Mantenha prompts e respostas fora da auditoria persistente. Sem force push, merge, deploy público ou custos.

O pacote de fontes não instala ferramentas globais. npm inclui `npm audit`. Confira e, se necessário, instale Gitleaks e Semgrep por distribuição oficial verificada. Inspecione índice, rastreados, histórico e artefatos. Execute Gitleaks com redação, `semgrep scan --metrics=off --config security/scanners/semgrep.yml apps scripts` e `npm audit --audit-level=high`. OSV teve 403 no Cloud. Veja [condições](docs/SCANNERS.md) para Trivy, ZAP, Checkov e Dependency-Check. As [oito coleções de skills](docs/SKILLS_INVENTORY.md) ficam inventariadas. A referência PostgreSQL da Supabase é documental e a instalação local fica fora do Git. Audite qualquer componente antes de usar.

Conclua com regressão reproduzível, validação dos casos negativos, resultados e limitações em PROJECT_STATE e HANDOFF. Atualize contratos, riscos e a fila pertinente. Preserve a base dos PRs. Só publique após os controles de segurança.

Para cada entrega, inclusive documental, siga a [regra permanente de prévias](AGENTS.md). O procedimento do #38 acima é histórico. A Preview 3 usa a branch `desktop/preview-3`. Não repita a criação de uma versão existente.
