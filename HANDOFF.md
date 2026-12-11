# Handoff do TalkByte

## 1. Resumo do App

Comunicação empresarial, Feed privado e controle autorizado de agentes. Node.js 24, TypeScript, HTML no servidor, SSE, PGlite e Bridge local. A branch de continuidade é `v70-core`, baseada no #18 (`a60fe77`) com a main `08e21cf` reconciliada. O último commit de implementação deste incremento é `dcfbe74`.

## 2. O que já está pronto

Canais, convites, mensagens diretas, Feed RSS/Atom manual, pareamento e auditoria de sessões têm testes de integração. Cadastro, logout e login via navegador passaram no Chromium 156 após correção da política de referrer. O Bridge exige aprovação local booleana e consulta do estado remoto antes de enviar o prompt. Há teste de cancelamento prévio, revogação e auditoria do resultado. A suíte integrada passou nos 33 testes. Para iniciar, execute `npm ci && npm run dev` e abra o endereço de loopback exibido.

## 3. Decisões de Arquitetura

Um processo por banco. Segredos e configuração são gerados pelo proprietário. O texto de prompts e respostas permanece volátil. Codex confirmou somente o handshake stdio com o processo real em Linux isolado. Ollama oferece diagnóstico local e há testes com transporte controlado. Preserve as aprovações nativas e o escopo por dispositivo e operação. [Contrato de provedores](docs/PROVIDER_CAPABILITIES.md)

## 4. Pendências e Bugs

- O monitor pode observar revogação depois da última consulta anterior ao despacho. Falta concessão de execução vinculada a uma tentativa. Há bloqueios para ferramentas, projetos locais, inferência real e suporte Windows 10/11 verificado.
- O limite de uso interrompeu trabalhos paralelos do v7. Os checkpoints locais isolados são instalação `56761d2`, threads `86f595d`, PWA `f3f2924`, Projects `2ebdd65`, privacidade/CI `7d55c51` e inventário parcial `7ff4152`. Use `git worktree list`. Threads e Projects têm migrações experimentais 1003/1004 fora da composição. A PWA contém a mesma correção de origem. Revise as diferenças antes de integrar. O pacote de patches separado permite recuperar essas frentes em outro ambiente a partir de `a60fe77`.
- #1 e #17 apresentam conflito histórico de documentação. A composição foi reconciliada para revisão e o #18 preserva sua base. Os testes de esquema anteriores em PostgreSQL 17.6 não qualificam o runtime em produção. A consulta OSV recebeu HTTP 403. [Riscos e critérios](docs/THREAT_MODEL.md) · [Estado e evidências](docs/PROJECT_STATE.md)

## 5. Próximo Passo Exato

**Modelo recomendado** GPT-6.2 Astra, raciocínio High. Confira o HEAD remoto de `v70-core`. Comece pela implementação `dcfbe74` ou seu descendente revisado. Execute `npm run lint && npm run typecheck && npm run build && npm test`. Para o teste nativo, com Playwright Python e Chromium disponíveis, use `python3 tests/browser/auth_forms.py`.

**Prompt de retomada**

> Na branch v70-core do TalkByte, implemente somente uma concessão curta e de uso único para a tentativa de execução remota de texto. Vincule-a no backend à sessão, ao dispositivo autenticado, à operação e ao modelo. Inspecione apps/web/src/agent-sessions.ts, apps/bridge/adapters/remote-agent.mjs e tests/workspace.test.ts. Preserve aprovação local. Teste em banco temporário concorrência, expiração, revogação e reinício. Aceite o incremento quando tentativas repetidas ou inválidas não chamarem o adaptador e a tentativa válida chamar uma única vez. Registre a janela residual de interrupção após início e atualize o HANDOFF.md.
