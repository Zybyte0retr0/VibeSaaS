# Fase 8 · PR #112

Base d53d9e063b011c599545b48bbc8f033e2d969d27. O PR #111 inclui 4d55e71. Nenhuma branch claude/lgpd-fase8 apareceu na consulta. A última migração compartilhada continua sendo a 1052.

## Isolamento das consultas do titular

LGPD-060 passou de AUSENTE para PARCIAL. A lista e o detalhe de solicitações próprias em privacy.ts mantêm os filtros do servidor e podem usar uma segunda barreira PostgreSQL. O contexto vem da conta autenticada. O pool mantém uma única conexão por transação. SET LOCAL e set_config local expiram no commit. Falhas descartam a conexão. O teste de integração força consultas sem filtro, com contas concorrentes, escrita proibida, leitura sem contexto e eventos.

Para reproduzir em ambiente descartável com Docker e Node 24, rode `docker pull postgres:17.6-bookworm` e `bash scripts/test-holder-rls.sh`. Para a suíte de concorrência geral use `bash scripts/test-postgres-pool.sh`.

O script SQL é opcional e vale apenas para uma instalação dedicada. Antes de usá-lo, revise as permissões de todos os clientes. A ativação de RLS bloqueia por padrão outras funções sem política. O proprietário das tabelas continua com os fluxos administrativos originais. O leitor não tem login, escrita ou BYPASSRLS e só recebe as colunas necessárias de solicitações, eventos e nomes de workspaces. A aplicação ainda abre o pool como proprietária e assume o leitor no recorte protegido. Isso não protege contra comprometimento do servidor nem contra SQL arbitrário.

Em um banco de teste já migrado, execute uma vez `psql -X -v ON_ERROR_STOP=1 -f scripts/setup/privacy-reader.sql` como proprietário com CREATEROLE. Configure TALKBYTE_HOLDER_RLS=1 no processo PostgreSQL do TalkByte e reinicie. A aplicação exige RLS efetiva nas duas tabelas. Para voltar às consultas originais, retire a variável e reinicie. Isso preserva as políticas no banco. O PGlite mantém a autorização da aplicação.

Ainda fora do recorte estão escritas, acompanhamento público por código, fila dos responsáveis, painel do controlador, incidentes, canais e mensagens diretas. Antes de ampliar, testar cada papel contra dois workspaces, remoção, convite vencido, canal privado, participantes de DM, retenção e restauração. Avaliar separação definitiva das credenciais de migração e execução.

## Dispositivos e conta

LGPD-083 permanece PARCIAL. O proprietário acessa os dispositivos por Configurações. A faixa consulta o estado a cada dez segundos em abas visíveis. O último contato não atesta transporte ativo. A revogação em lote serializa com o pareamento, invalida códigos pendentes e bloqueia novas operações por token. Não comprova parada da inferência. O esquema não registra data de vínculo nem modelo físico. Validar os adaptadores e o transporte com ferramentas autorizadas antes de declarar cobertura completa.

A faixa de sete dias de 2FA agora integra o alerta da ativação atual quando ele está visível. Marcar como visto preserva o aviso durante a carência. O teste HTTP cobre a confirmação, a sessão secundária e os códigos. A verificação manual automatizada com Chromium usou conta sintética, larguras 390 e 1280 e outro login com código de recuperação.

## Evidências e governança

LGPD-137 e LGPD-180 permanecem PARCIAIS. O [dicionário](../compliance/lgpd/FIELDS.md) complementa a descrição dos fluxos. Atualize fields.json com classificação explícita e rode `node scripts/data-dictionary.mjs` e `node --test tests/data-dictionary.test.ts`. O teste confere tabelas e colunas públicas do banco migrado no PGlite, documento gerado e identificadores da matriz. Dados externos dependem de revisão manual. Permanecem pendentes prazos, bases legais, fornecedores, dados da CEZBYTE e validação jurídica.

## Dependências históricas

GitHub informou doze rascunhos antes do #112. Preservar #47 (463b7f8) como recuperação. A cadeia #51 (3a485d3) → #52 (4f16f04) → #53 (5ec8bbe) → #54 (ac567ae) parte de docs/master-plan. Comparar a composição #57 (fd3d504) com ela antes de qualquer integração, em especial as migrações de agentes, vínculo e limites. O #57 tem conflitos com main. Dependem dessa base em sequência #58 (ce2d66f), #59 (1a34182), #61 (182d7fb), #63 (b771781) e #70 (889ec4d). O #75 (6a9bb9e) também conflita com main. Nenhum deles foi integrado ou encerrado. CI de uma base antiga não valida uma composição nova.
