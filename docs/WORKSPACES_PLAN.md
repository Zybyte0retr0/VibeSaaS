# Parte C · Workspaces

Uma conta pode ser dona de várias empresas, membro de outra e convidada em espaços de clientes. Cada espaço tem permissões independentes.

## 1. Dados e migração 1008

- Em uma transação no PGlite e no PostgreSQL, remover apenas a unicidade de `workspace.owner_id` e criar índice não único. Preservar chave estrangeira, IDs, histórico e vínculos. Comparar contagens e conferir referências antes de confirmar.
- Manter uma `organization` por workspace. A visão `workspace_access` combina o dono com `membership`, cuja chave é o par espaço/conta. Impedir associação duplicada do dono.
- Guardar a preferência de espaço por conta, inicialmente vazia. Na entrada ou reinício, validar o acesso antes de restaurá-la. Se inválida, mostrar o seletor. Manter o espaço ativo por sessão para uma troca não deslocar outros dispositivos.

## 2. Permissões

| Papel | Leitura e escrita no espaço ativo | Gestão |
| --- | --- | --- |
| Dono (`owner`) | Direitos de admin e configurações do espaço | Nomear e remover admins, gerenciar todos os demais papéis |
| Admin (`administrator`) | Direitos de membro e criação de canais | Convidar, alterar e remover membros e convidados |
| Membro (`member`) | Ler e publicar em canais e threads autorizados, participar de conversas privadas | Sair |
| Convidado (`guest`) | Somente ler canais e threads permitidos | Sair |

Nenhum papel abre conversas privadas alheias. Em `auth.ts` e `collaboration.ts`, validar sessão, espaço, papel e recurso em cada rota. Nas escritas, revalidar sob trava na mesma transação, na ordem sessão, associação e recurso.

Vincular cada stream SSE à sessão, ao espaço e à versão do acesso. Renovar a versão ao mudar de papel ou reingressar. Após o commit, avisar todas as instâncias para fechar os streams afetados imediatamente. Antes de emitir ou reconectar, rejeitar contextos antigos mesmo se o aviso falhar. Na troca de espaço, cancelar requisições anteriores e descartar eventos atrasados.

## 3. Convites e remoção

Reutilizar `invitation`. Validar o papel permitido, exibir o link uma vez e guardar só o hash. Expiração padrão de 24 horas. No aceite autenticado, travar o convite, conferir prazo, revogação, uso e autoridade atual do emissor. Recusar dono e associados existentes. Criar a associação e marcar o uso na mesma transação. Revogar convites pendentes na perda de autoridade. Após o aceite, remover a associação para encerrar o acesso.

## 4. Telas

Em `views.ts`, oferecer criação por nome, seletor com papel e painel de membros e convites. Criar espaço, organização e canal inicial juntos. Ao alternar, limpar a tela e reiniciar cursores por espaço. Permitir saída a quem não for dono. Exigir confirmação para remover ou mudar papéis.

## 5. Testes previstos

- Migrar e reabrir nos dois bancos sem perder dados. Uma conta possui dois espaços e participa de outros dois com papéis diferentes.
- Disputar dois aceites, expiração e revogação durante o aceite. No máximo uma associação, sem promoção indevida.
- Inverter a ordem de escrita e remoção ou rebaixamento com duas conexões PostgreSQL. Nenhuma escrita autorizada após a perda do direito.
- Trocar papel, remover, readmitir e alternar com SSE aberto. Bloquear reconexão antiga e vazamentos por URL, cursor ou cache entre canais, conversas, dispositivos e avisos.

## 6. Três commits de implementação

1. **Dados** — Migração 1008, criação transacional, preferência e testes de preservação.
2. **Acesso** — Papéis, convites, revogação e encerramento de streams com testes concorrentes.
3. **Interface** — Criação, seletor, gestão e testes de isolamento no navegador e após reinício.

## Verificação no PR #49

- Em **Workspaces**, crie um espaço e alterne pela barra lateral. O formulário usa POST. A preferência vale no próximo login e o espaço atual é separado por sessão. O aceite de convite abre o espaço na sessão atual. A saída e a perda do acesso levam ao seletor.
- Use **Gerenciar acesso** para convidar, alterar papel e remover. Os controles administrativos de pessoas são separados dos dispositivos e das IAs do dono. O código de convite aparece uma vez.
- Os streams da interface incluem a versão do acesso. Mudanças emitem uma notificação transacional com a versão descartada. No PostgreSQL há uma conexão de escuta dedicada além das quatro do pool. Se o aviso falhar, os streams revalidam o acesso antes do próximo lote. Dados já entregues ao cliente não podem ser recuperados.
- Após `npm ci` e `npm test`, execute `python3 -B tests/browser/workspaces.py` e `python3 -B tests/browser/workspace_layout.py` com Chromium e Playwright. Para concorrência, carga e notificação entre instâncias, use `bash scripts/test-postgres-pool.sh` com a imagem local PostgreSQL 17.6 e sem rede.
