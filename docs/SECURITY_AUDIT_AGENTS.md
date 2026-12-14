# Auditoria de segurança · controle autorizado de IA (Etapa 12, parte agentes)

Branch `claude/remote-guard` (Partes 1–3). Não cobre Comunidades, Feed nem skills.

## Escopo

`apps/bridge/**` (bridge, desktop, private-device, folders, native-sessions, adaptadores), `scripts/desktop/**`, rotas `/api/bridge/v1/**`, `/agent/**`, `/mobile/**`, `/integrations`, `/devices`, `/remote/**` e os módulos `agent-*.ts`, `device-link*.ts`, `remote-guard.ts`, `verified-relays.ts`, `desktop*.ts`, `web-push.ts`, `notifications.ts`.

## Método

Leitura do código, depois tentativa de quebra com testes (PGlite e PostgreSQL com banco próprio). Só dados sintéticos. Testes novos: `tests/agent-audit.test.ts`, `tests/agent-audit-bridge.test.ts` e um caso em `tests/remote-guard.test.ts`.

## Achados confirmados

Os de 1 a 5 tinham teste que falhava antes da correção. Os de 6 a 8 são endurecimentos sem exploração demonstrada; o teste garante o comportamento e a guarda.

| # | Sev. | Onde | Problema | Correção | Teste |
|---|------|------|----------|----------|-------|
| 1 | Média | `server.ts` (rota `/agent/history`, antes do bloqueio de origem) | Com o modo entre redes desligado, um celular fora da rede local ainda lia e alterava a retenção do histórico do chat, porque a rota vinha antes da checagem de origem. | Bloqueio movido para antes da rota e estendido a `/agent/history`. | `remote-guard.test.ts` "o histórico do chat também respeita..." |
| 2 | Média | `adapters/claude-folder.mjs` (`escapes`) | Padrões de Glob/Grep como `{../,}x` ou `**/..` passavam, pois só se testava `..` como segmento inteiro. | Qualquer `..` no padrão é recusado. | `agent-audit.test.ts` (mapTool) |
| 3 | Média | `folders.mjs` (`inside`) | `~/.ssh/id_rsa` era tratado como pasta literal `~` dentro da raiz; se o CLI expandir `~`, a aprovação valeria para a home. | Alvos iniciados por `~` são recusados. | `agent-audit.test.ts` (inside) |
| 4 | Média | `folders.mjs` (`validateFolder`) | O CLI `folders add` só protegia o diretório do Bridge: dados do perfil desktop (`~/.config/TalkByte`, APPDATA) e credenciais (`.ssh`, `.gnupg`, `.aws`, `.claude`, `.codex`) podiam ser autorizados. | Lista fixa de caminhos sensíveis sempre aplicada, inclusive na revalidação de `get()`. | `agent-audit.test.ts` (pastas) |
| 5 | Baixa | `web-push.ts` (`internalAddress`) | IPv4 embutido em IPv6 na forma hexadecimal (`::ffff:7f00:1`), compatível, NAT64 e 6to4 não eram tratados como internos. Mitigado pela lista de hosts e por só haver tráfego aos hosts da lista, mas a defesa pós-DNS tinha lacuna. | Análise dos oito grupos; formas embutidas julgadas pelo IPv4 contido; entrada inválida é interna. | `agent-audit.test.ts` (web push) |
| 6 | Baixa | `web-push.ts` (`revokeWhere`) | SQL com `${where}` (apenas constantes internas, sem injeção real), mas casa com a regra `talkbyte-no-interpolated-sql`. | Três instruções fixas, sem interpolação. | `web-push.test.ts` existente e `agent-audit.test.ts` |
| 7 | Baixa | `server.ts` (credencial do desktop) | `X-TalkByte-Desktop` comparada com `!==` (não constante). Risco prático mínimo: chave de 256 bits só em loopback. | `timingSafeEqual` sobre SHA-256. | `agent-audit.test.ts` (servidor desktop) |
| 8 | Baixa | `scripts/desktop/main.mjs` | Só havia `setPermissionRequestHandler`; checagens de permissão (`setPermissionCheckHandler`) ficavam no padrão. | Negadas também. | `agent-audit.test.ts` (guarda estática do Electron) |

## Verificado sem falha (testes de regressão adicionados)

- Bridge: Bearer só no formato exato de 43 caracteres, nunca por cookie, query ou token de sessão; dispositivo irmão, de outra conta e revogado recebem 404/409/401 em todas as rotas `agent/*`, `heartbeat`, `link`, `sessions`; a tentativa fica `revoked`.
- Concessão de uso único (segunda concessão, replay do despacho, token de outro), eventos fora de ordem, repetidos, zero ou gigantes (`sequence` do provedor estrita), nada aceito após `completed`.
- CSRF: toda rota POST de `/mobile`, `/agent`, `/integrations`, `/devices`, `/remote` recusa Origin ausente, `null`, estranho ou `localhost` em vez do host; celular com Origin certo não alcança integrações, dispositivos, controle remoto nem `/agent/start|decide|cancel`.
- Pastas: symlink, junção para `/`, `..`, `~`, absoluto equivalente, pasta registrada trocada por link (revalidada em `get()`), symlink criado dentro da pasta.
- Servidor de aprovação (loopback): só `127.0.0.1`, token de 256 bits comparado por digest, 401 antes de tudo, 413 acima de 64 KiB, JSON profundo ou inválido vira 400, fecha ao fim; `mcp.json` 0600 em diretório 0700, removido ao fechar; token só no `env` do MCP, nunca no argv.
- Ambiente dos filhos: só `PATH`, `HOME`, `USERPROFILE`, `SystemRoot`, `APPDATA`, `LOCALAPPDATA`, `TMP`, `TEMP`, `LANG` e as duas variáveis de aprovação (extras fora da lista ou acima de 512 caracteres lançam erro). Segredos do processo (`*_TOKEN`, `*_API_KEY`, `NODE_OPTIONS`, `LD_PRELOAD`, `DATABASE_URL`) não chegam ao CLI.
- Codex e Claude: decisões padrão são recusa (`=== true` exigido; requisição desconhecida encerra; comando é `decline`). Coberto por `folder-approvals.test.ts`.
- Electron: sandbox, isolamento de contexto, sem `nodeIntegration`, `window.open` negado, navegação só local, requisições externas canceladas, preload expõe só `talkbyteDesktop` e `talkbyte.folders`; IPC valida remetente, quadro principal e origem, com limite por minuto. `desktopKey` efêmera, `Host` fixo em `127.0.0.1:porta`.
- Web Push: lista de hosts, sem porta, credenciais ou IP literal; DNS resolvido uma vez e conexão ao IP checado; sem redirecionamentos; assinaturas seladas (AES-256-GCM) e `endpoint_hash` por HMAC; push sem conteúdo.
- SQL: nenhuma interpolação `${}` em consultas dos módulos auditados (achado 6 era o único caso).

## Não confirmado ou limite conhecido

- **TOCTOU entre `inside()` e o CLI.** A aprovação é por caminho; o CLI executa depois. Um link simbólico criado dentro da pasta entre a checagem e o uso não é visto. Mitigações: a pasta é revalidada (`realpath`) antes de cada decisão e na partida, e o sandbox do CLI continua ativo. Não há como fechar sem o CLI aceitar descritores; fica documentado.
- **Hard links.** Um arquivo dentro da pasta com hard link para fora seria editado em ambos. Não detectado (exigiria `nlink` por escrita). Não confirmado em uso real.
- **Windows.** `C:\`, `\\?\`, UNC, maiúsculas e junções usam `path` da plataforma e a comparação sem distinção de caixa no código, mas só foram exercitados em Linux. Depende do teste real em Windows x64.
- **Formato real do Claude Code e do Codex** (`--permission-prompt-tool`, `accept`/`decline`, `changes[].path`, expansão de `~` e de chaves no Glob): depende do teste real do dono. As correções 2 e 3 são conservadoras para qualquer comportamento.
- **Controle fora da rede local** (D2): hoje desligado e testado; atrás de proxy qualquer cabeçalho de encaminhamento bloqueia. Decisão do dono.
- **Instalador sem assinatura** (SmartScreen) e `webRequest` do Electron: validar no teste real. O Electron não foi executado neste ambiente (guarda estática).
- Semgrep não está instalado; a regra de SQL foi conferida por busca textual.
