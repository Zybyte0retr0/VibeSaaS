# Parte C · Workspaces

**Feita no [PR #49](https://github.com/Zybyte0retr0/VibeSaaS/pull/49)** em `product/workspaces-c`, sobre o #48. As três etapas estão implementadas e verificadas. O PR continua em rascunho.

Uma conta pode ser dona de várias empresas, membro de outra e convidada em espaços de clientes. Cada espaço tem permissões independentes.

## 1. Dados e migração 1008

- A migração 1008 substitui a restrição de unicidade de `workspace.owner_id` por um índice não único em PGlite e PostgreSQL. A transação preserva chaves estrangeiras, IDs e histórico. Confere contagens e vínculos antes do commit.
- Cada workspace tem uma `organization`. A visão `workspace_access` reúne o dono e as linhas de `membership`, cuja chave é o par espaço/conta. Uma associação adicional do dono é recusada.
- `account.preferred_workspace` guarda a preferência para o próximo login. `session.active_workspace` mantém a seleção atual independente por sessão. O servidor confere o acesso e mostra o seletor se a associação tiver sido removida.

## 2. Permissões

| Papel | Leitura e escrita no espaço ativo | Gestão |
| --- | --- | --- |
| Dono (`owner`) | Direitos de admin e configurações do espaço | Nomear e remover admins, gerenciar todos os demais papéis |
| Admin (`administrator`) | Direitos de membro e criação de canais | Convidar, alterar e remover membros e convidados |
| Membro (`member`) | Ler e publicar em canais e threads autorizados, participar de conversas privadas | Sair |
| Convidado (`guest`) | Somente ler canais e threads permitidos | Sair |

Nenhum papel abre conversas privadas alheias. Gerenciar pessoas não concede acesso aos dispositivos e às IAs do dono. Nas escritas de colaboração, a transação revalida a autorização e trava primeiro a sessão, depois a associação e por fim o recurso.

Cada stream SSE da interface usa a versão da sessão e do acesso. Trocar de espaço renova `scope_version`. Mudar de papel ou reingressar renova `access_version`. A notificação após o commit encerra os streams afetados. A revalidação antes do próximo lote protege contra perda do aviso.

## 3. Convites e remoção

O convite exibe o código uma vez e guarda só o hash em `invitation`. Expira em 24 horas. O aceite autenticado verifica a autoridade do emissor, trava o convite e confere prazo, revogação e uso. Recusa o dono e quem já participa. A criação da associação e o consumo do convite são atômicos. A perda de autoridade revoga convites pendentes do administrador. Para encerrar um acesso já aceito, remova a associação.

## 4. Telas

**Workspaces** permite criar um espaço com organização e canal inicial, ver o papel e alternar pela barra lateral. **Gerenciar acesso** reúne convites, mudanças de papel e remoções com confirmação. Quem não é dono pode sair. A troca limpa a conversa, os rascunhos e os cursores da tela anterior.

## 5. Evidências dos testes

- **PGlite** — A reabertura preservou a seleção por sessão e a preferência de login. A conta de teste era dona de dois espaços, membro de outro e convidada em um quarto.
- **PostgreSQL 17.6** — Dois aceites simultâneos produziram uma só associação. Convites vencidos ou revogados durante a espera foram recusados.
- **Concorrência** — As duas ordens de escrita e revogação foram exercitadas com conexões independentes. Uma mudança de papel encerrou o stream em outra instância.
- **HTTP e Chromium** — Os testes verificaram a recusa de contexto antigo após readmissão, a separação de mensagens e rascunhos na troca, a retirada da escrita ao virar convidado e a saída do espaço.

## 6. Três commits de implementação

- [x] **Dados** · `deaf531` · Migração 1008, criação e seleção por sessão.
- [x] **Acesso** · `5fbc2cc` · Papéis, convites, revogação e streams.
- [x] **Interface** · `62e8c67` · Seletor, gestão e testes no navegador.

## Como reproduzir e o que observar

- Em **Workspaces**, crie um espaço e alterne pela barra lateral. O formulário usa POST. A preferência vale no próximo login e o espaço atual é separado por sessão. O aceite de convite abre o espaço na sessão atual. A saída e a perda do acesso levam ao seletor.
- Use **Gerenciar acesso** para convidar, alterar papel e remover. Os controles administrativos de pessoas são separados dos dispositivos e das IAs do dono. O código de convite aparece uma vez.
- Os streams da interface incluem a versão do acesso. Mudanças emitem uma notificação transacional com a versão descartada. No PostgreSQL há uma conexão de escuta dedicada além das quatro do pool. Se o aviso falhar, os streams revalidam o acesso antes do próximo lote. Dados já entregues ao cliente não podem ser recuperados.
- Após `npm ci` e `npm test`, execute `python3 -B tests/browser/workspaces.py` e `python3 -B tests/browser/workspace_layout.py` com Chromium e Playwright. Para concorrência, carga e notificação entre instâncias, use `bash scripts/test-postgres-pool.sh` com a imagem local PostgreSQL 17.6 e sem rede.
