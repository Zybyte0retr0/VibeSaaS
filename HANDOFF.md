# Handoff do TalkByte

## 1. Resumo do App

Comunicação empresarial, Feed privado e controle autorizado de agentes. Node.js 24, TypeScript, HTML no servidor, SSE, PGlite e Bridge local. A branch de continuidade é `v70-core`, baseada no #18 (`a60fe77`) com a main `08e21cf` reconciliada. A concessão de despacho foi acrescentada após a revisão `4f32da2`. Consulte o HEAD de `v70-core`.

## 2. O que já está pronto

Canais, convites, mensagens diretas, Feed RSS/Atom manual, pareamento e auditoria de sessões têm testes de integração. Cadastro, logout e login via navegador passaram no Chromium 156 após correção da política de referrer. O Bridge exige aprovação local booleana e consulta do estado remoto antes de enviar o prompt. Há teste de cancelamento prévio, revogação e auditoria do resultado. A migração 1005 guarda o hash e o prazo da concessão e registra seu consumo atômico. A suíte integrada cobre concorrência, escopo inválido, expiração, revogação e reinício com PGlite temporário e adaptador contador. Para iniciar, execute `npm ci && npm run dev` e abra o endereço de loopback exibido.

## 3. Decisões de Arquitetura

Um processo por banco. Segredos e configuração são gerados pelo proprietário. O texto de prompts e respostas permanece volátil. Codex confirmou somente o handshake stdio com o processo real em Linux isolado. Ollama oferece diagnóstico local e há testes com transporte controlado. Preserve as aprovações nativas e o escopo por dispositivo e operação. [Contrato de provedores](docs/PROVIDER_CAPABILITIES.md)

## 4. Pendências e Bugs

- A concessão de cinco segundos cobre o início da tentativa. Após seu consumo, uma revogação pode chegar entre o despacho e a próxima consulta do monitor. A interrupção do transporte não atesta a parada da inferência. Atualize backend e Bridge juntos para a geração remota com envelope v2. Há bloqueios para ferramentas, projetos locais, inferência real e suporte Windows 10/11 verificado.
- O limite de uso interrompeu trabalhos paralelos do v7. Os checkpoints locais isolados são instalação `56761d2`, threads `86f595d`, PWA `f3f2924`, Projects `2ebdd65`, privacidade/CI `7d55c51` e inventário parcial `7ff4152`. Use `git worktree list`. Threads e Projects têm migrações experimentais 1003/1004 fora da composição. A PWA contém a mesma correção de origem. Revise as diferenças antes de integrar. O pacote de patches separado permite recuperar essas frentes em outro ambiente a partir de `a60fe77`.
- #1 e #17 apresentam conflito histórico de documentação. A composição foi reconciliada para revisão e o #18 preserva sua base. Os testes de esquema anteriores em PostgreSQL 17.6 não qualificam o runtime em produção. A consulta OSV recebeu HTTP 403. [Riscos e critérios](docs/THREAT_MODEL.md) · [Estado e evidências](docs/PROJECT_STATE.md)

## 5. Próximo Passo Exato

**Modelo recomendado** GPT-6.2 Astra, raciocínio High. Confira o HEAD de `v70-core`. Para validar esta revisão, execute `npm ci && npm run lint && npm run typecheck && npm run build && npm test`. Aplique a migração também no ensaio com PostgreSQL descrito em docs/POSTGRES_COMPATIBILITY.md. O esquema passou em PostgreSQL 17.6 na aplicação e reaplicação das nove migrações.

**Prompt de retomada**

> Na branch v70-core, valide a janela de interrupção após o início da tentativa em um dispositivo com modelo Ollama local já instalado e autorizado. Leia docs/REMOTE_PROTOCOL.md. Distinga interrupção do transporte, resposta do provedor e momento observável da parada. Registre as condições do ensaio, sem salvar prompts ou credenciais. Se o provedor estiver indisponível, registre o bloqueio e preserve o teste controlado.
