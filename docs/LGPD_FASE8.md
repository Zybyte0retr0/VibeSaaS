# Fase 8 · isolamento por transação no PostgreSQL

Base d53d9e063b011c599545b48bbc8f033e2d969d27. O PR #111 inclui 4d55e71. Nenhuma branch claude/lgpd-fase8 apareceu na consulta. A última migração compartilhada continua sendo a 1052.

## Isolamento das operações

O item LGPD-060 continua PARCIAL. A integração estende a leitura do titular do rascunho #112. Cada operação protegida define um papel PostgreSQL e o contexto da conta somente na conexão da transação. A aplicação verifica a identidade do papel e a efetividade de RLS ao abrir o banco e novamente em cada operação. No commit o contexto expira. Em erro o pool descarta a conexão e o PostgreSQL reverte a transação. As travas e os filtros de autorização do servidor continuam obrigatórios.

| Papel sem login | Cobertura adicional quando habilitado |
|---|---|
| talkbyte_holder | Lista, detalhe e eventos de solicitações da própria conta |
| talkbyte_request | Abertura, cancelamento e eventos dessas operações. O pedido ligado a um workspace exige vínculo vigente |
| talkbyte_controller | Contagem, lista, detalhe, abertura, alterações, linha do tempo e exportação dos incidentes do workspace de que a conta é dona |
| talkbyte_chat | Histórico de canal, thread e conversa direta, busca, envio de mensagens e respostas e inserção de menções. A integração inclui a leitura do conteúdo em eventos SSE de chat. A view talkbyte_rls.session só permite revalidar a sessão em uso |

O modelo atual de canais autoriza por workspace. Não há atributo de canal privado no esquema analisado. Mensagens diretas exigem participante autorizado e mantêm a distinção entre acesso de leitura e de escrita após exclusão de conta. A proteção de mensagens não cobre todos os caminhos. Escritas de edição e exclusão, SSE de comunidades, exportações de dados, rotinas de retenção, manutenção, metadados de contas e vínculos, fila administrativa, acompanhamento público e incidentes da plataforma ainda dependem de controles da aplicação. O login do serviço continua sendo proprietário do esquema para migrar e executar essas operações. É preciso separar credenciais de execução e migração antes de alegar proteção contra comprometimento do servidor.

### Eventos ao vivo

A abertura e a reconexão de canais, threads e mensagens diretas usam a conta autenticada e o hash da sessão. Com RLS ativo, a ausência da conta impede a abertura. A view de sessão exige que o hash pertença a essa conta. O LiveHub verifica os vínculos e agrupa as conexões por tipo de fluxo, conta e workspace. As leituras de mensagens novas, edições, remoções e mudanças na raiz das threads usam o papel de chat, uma transação por lote de leitura. A transação termina antes de revalidar o acesso e enviar o conteúdo.

A validação de metadados (sessões, vínculos, alvo e existência da raiz) continua com o login do serviço. A aplicação descarta edições se a revalidação detectar revogação após a consulta e recusa convidados vencidos mesmo antes da limpeza periódica. A escrita no socket não é atômica com a consulta. Presença, recibos e notificações de outros módulos continuam fora desta cobertura.

Com a opção desligada, os lotes de novidades continuam agrupados por tipo. Uma alteração a entregar exige uma nova validação. A opção ligada aumenta o número de transações com o número de pares conta/workspace ativos. Meça latência do ciclo e pressão do pool antes de qualquer ativação em escala.

### Reprodução e instalação

1. Para validar sem dados reais, execute `docker pull postgres:17.6-bookworm` e `bash scripts/test-holder-rls.sh` na raiz com Node 24. O script cria um cluster descartável sem porta TCP e usa um proprietário sem privilégios de superusuário. Ele testa atualização sobre dados existentes, duas organizações, concorrência, rollback, HTTP, remoção de membro, convidado vencido, leitura sem filtro e falha segura na abertura. A suíte geral de concorrência está em `bash scripts/test-postgres-pool.sh`.
2. Use um cluster dedicado de teste já migrado. Confira o destino de psql, o backup e as permissões de todos os clientes. As funções de banco valem para todo o cluster. Outros usuários sem políticas podem perder acesso. Os scripts requerem o dono das tabelas com CREATEROLE e permissão de criar esquema. Não execute em produção sem revisão de papéis e plano de restauração.
3. Execute uma única vez `psql -X -v ON_ERROR_STOP=1 -f scripts/setup/privacy-reader.sql` se o leitor do titular ainda não estiver instalado. Depois execute `psql -X -v ON_ERROR_STOP=1 -f scripts/setup/scoped-rls.sql`. Cada script usa transação própria. Papéis conflitantes ou políticas adicionais exigem revisão.
4. Defina `TALKBYTE_SCOPED_RLS=1` no processo do TalkByte configurado com PostgreSQL. Reinicie e confira a saúde, as permissões e os fluxos acima. Se faltar papel ou uma tabela protegida estiver sem RLS, a abertura deve falhar. O modo anterior `TALKBYTE_HOLDER_RLS=1` habilita apenas leitura do titular. PGlite mantém a autorização da aplicação.
5. Para voltar ao comportamento anterior, remova a variável nova e reinicie o serviço. Isso preserva políticas e papéis no banco e não restaura as permissões de outros clientes. Para reverter alterações no banco use o plano de recuperação aprovado para a instância.

## Escritas de edição e exclusão e integrações (migrações 1060–1062)

Com `TALKBYTE_SCOPED_RLS=1`, editar e apagar a própria mensagem de canal, resposta de thread ou conversa direta, e as menções, passam a rodar sob `talkbyte_chat`, depois de todas as travas (`message-edit.ts`). Cada tabela tem política de UPDATE (autor igual à conta, escopo do workspace) e concessão só das colunas de texto e de tempo. Os gatilhos do registro de exclusões e das reações usam `SECURITY DEFINER` (1062): o papel de chat não ganha escrita nessas tabelas. O papel novo `talkbyte_integration` lê e escreve `device_permission` e `workspace_ai_policy` apenas das linhas de dispositivos e workspaces da conta (`integrations.ts`). A trilha é gravada antes de trocar de papel, na mesma transação.

Instalação: depois de `scoped-rls.sql`, execute uma vez `psql -X -v ON_ERROR_STOP=1 -f scripts/setup/scoped-rls-fase8.sql` (exige as migrações 1061 e 1062, aplicadas ao abrir o banco). Sem esse arquivo a partida com a opção ligada falha de propósito. `scripts/test-holder-rls.sh` não aplica o arquivo novo; o teste `tests/holder-rls.test.ts` aplica os dois. Ainda sem RLS: exportações, retenção, comunidades, fila administrativa e demais tabelas da fase.

## Windows e prévias

Os rascunhos #112–#115 criavam prévias 8 a 11 e testavam o instalador no Windows da CI. A integração removeu isso por decisão do dono: nenhum job `windows-*` novo, nenhum teste automático em Windows no GitHub Actions e nenhuma criação de rascunho de prévia. `desktop.yml`, `scripts/desktop` e a versão do instalador voltaram ao estado da `main`. A validação no Windows é manual, pelo roteiro do PR.

## Dispositivos e conta

LGPD-083 permanece PARCIAL. O proprietário acessa os dispositivos por Configurações. A faixa consulta o estado a cada dez segundos em abas visíveis. O último contato não atesta transporte ativo. A revogação em lote serializa com o pareamento, invalida códigos pendentes e bloqueia novas operações por token. Não comprova parada da inferência. O esquema não registra data de vínculo nem modelo físico. Validar os adaptadores e o transporte com ferramentas autorizadas antes de declarar cobertura completa.

A faixa de sete dias de 2FA agora integra o alerta da ativação atual quando ele está visível. Marcar como visto preserva o aviso por sete dias (desde `claude/seg-conta-comprometida` a faixa é só informativa: não há janela que dispense o código). O teste HTTP cobre a confirmação, a sessão secundária e os códigos. A verificação manual automatizada com Chromium usou conta sintética, larguras 390 e 1280 e outro login com código de recuperação.

## Evidências e governança

LGPD-137 e LGPD-180 permanecem PARCIAIS. O [dicionário](../compliance/lgpd/FIELDS.md) complementa a descrição dos fluxos. Atualize fields.json com classificação explícita e rode `node scripts/data-dictionary.mjs` e `node --test tests/data-dictionary.test.ts`. O teste confere tabelas e colunas públicas do banco migrado no PGlite, documento gerado e identificadores da matriz. Dados externos dependem de revisão manual. Permanecem pendentes prazos, bases legais, fornecedores, dados da CEZBYTE e validação jurídica.

## Dependências históricas

GitHub informou doze rascunhos antes do #112. Preservar #47 (463b7f8) como recuperação. A cadeia #51 (3a485d3) → #52 (4f16f04) → #53 (5ec8bbe) → #54 (ac567ae) parte de docs/master-plan. Comparar a composição #57 (fd3d504) com ela antes de qualquer integração, em especial as migrações de agentes, vínculo e limites. O #57 tem conflitos com main. Dependem dessa base em sequência #58 (ce2d66f), #59 (1a34182), #61 (182d7fb), #63 (b771781) e #70 (889ec4d). O #75 (6a9bb9e) também conflita com main. Nenhum deles foi integrado ou encerrado. CI de uma base antiga não valida uma composição nova.
