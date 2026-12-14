# Integrações de IA

| Integração | Estado | Evidência |
| --- | --- | --- |
| TalkByte Bridge | Verified | Pareamento real, heartbeat e revogação pelo cliente Node |
| Codex local | Pending | Repositório oficial `openai/codex` acessível. Avaliar App Server, notificações, aprovação e cancelamento com cliente local autorizado |
| Claude Code | Pending | Repositórios oficiais do CLI e do Agent SDK acessíveis. Validar escopos, condições comerciais e reaproveitamento do login local autorizado |
| Codex Cloud | Blocked | A página oficial retornou 403 no proxy desta máquina. Contrato de API pública ainda precisa de verificação |
| Demais agentes | Pending | Compatibilidade depende de documentação oficial e testes com a versão real |

O proxy também retornou 403 nas páginas oficiais de App Server, Claude Code Remote Control e Claude Agent SDK. As consultas Git confirmaram a disponibilidade dos repositórios de origem. As capacidades ainda precisam de teste.

## Triagem v6.2

As origens oficiais de Claude Agent SDK, Codex, Gemini CLI, OpenCode, GitHub Copilot CLI e Ollama responderam a consultas Git. As interfaces candidatas são, respectivamente, o Agent SDK, o App Server, o modo programático da CLI, o SDK ou servidor do OpenCode, a interface programática do Copilot e a API local do Ollama. Cada uma ainda precisa de verificação de versão, termos, permissões e contrato. Nenhum adaptador de IA foi habilitado neste incremento. A operação `bridge.probe` confirma apenas a conectividade do Bridge.

## Triagem v6.3

| Candidato | Evidência e limite |
| --- | --- |
| Codex local | CLI 0.172.0-alpha.2 presente. `codex app-server --help` confirma a interface experimental e os geradores de schema. A origem oficial foi consultada. Não foi disponibilizada uma conta autorizada para inferência do TalkByte |
| Claude Code | Agent SDK identificado na origem oficial. CLI ausente no ambiente. Remote Control não foi tratado como API pública de terceiros |
| Ollama | API local de versão e chat NDJSON implementada em adaptador experimental. Sem serviço ou modelo neste ambiente. O registro de modelos e o site de documentação retornaram 403 |
| OpenCode | Origem oficial acessível. Servidor e SDK são candidatos. CLI ausente |
| Gemini CLI | Origem oficial acessível. Modo programático é candidato. CLI ausente |

O teste usa respostas determinísticas e verifica o contrato, não a inferência. Nenhum agente executou modelo real nesta máquina. A operação interativa `agent-local` usa o Ollama do próprio operador quando disponível e mantém conteúdo no terminal. Não está ligada a sessões remotas em produção.

Na v6.4, o Bridge integrado à web executa a operação experimental de texto via Ollama local. O fluxo foi testado com um endpoint controlado no transporte de testes. O Ollama não respondeu em loopback nesta máquina e nenhum modelo foi baixado. Não foram executadas inferências via Codex local, Claude Code ou Codex Cloud.

## Contratos verificáveis v6.5

O comando de verificação lê artefatos locais e informa quais pontos do contrato estão presentes. Ele não inicia provedores ou sessões e não usa credenciais.

- Codex CLI 0.172.0-alpha.2. O JSON Schema gerado por app-server expôs initialize, thread/start, thread/resume, turn/start, turn/interrupt, item/agentMessage/delta, turn/completed e item/commandExecution/requestApproval.
- Claude Agent SDK 0.3.337. A declaração publicada expôs query, Query.interrupt, supportedModels, canUseTool, abortController, resume e eventos parciais. O pacote foi obtido sem scripts de instalação. Seu código executável não foi carregado.
- Codex Cloud. A tentativa de consultar a documentação pública retornou HTTP 403 no proxy. A integração permanece pendente, sem endpoints privados ou chamadas autenticadas.
- Ollama. Sem serviço em loopback nesta instância. Preservamos o adaptador existente e seus testes de transporte.

Reproduza a verificação com o ambiente de desenvolvimento instalado e artefatos obtidos dos fornecedores:

```sh
codex app-server generate-json-schema --out /caminho/temporario/schema
node scripts/provider-contracts.mjs codex /caminho/temporario/schema
node scripts/provider-contracts.mjs claude /caminho/temporario/sdk.d.ts
```

O estado contract-only confirma presença estrutural. Autenticação, comportamento em tempo de execução, cancelamento efetivo, custos e permissões comerciais ainda exigem validação com uma instalação autorizada.

## Prova de inicialização local v7

Com Node.js 24 e Codex no PATH, execute `node scripts/verify-codex-stdio.mjs`. A sonda cria um diretório temporário vazio, usa esse diretório para o perfil e o processo, limita o frame a 16 KiB e encerra após oito segundos. Pelo stdio oficial envia somente `initialize` e `initialized`. Valida o identificador e os campos da resposta. Suprime caminhos, stderr e metadados privados.

A CLI 0.172.0-alpha.2 completou a negociação real em Linux x64 num contêiner descartável sem rede, com sistema de arquivos raiz somente leitura e diretório temporário gravável. A imagem recebeu apenas Node, Codex, o contrato de inicialização e a sonda. Autenticação, inferência, acesso a projetos, execução de ferramentas e retomada continuam pendentes.
