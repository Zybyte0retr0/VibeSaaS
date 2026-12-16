# Estudo de impacto: criptografia ponta a ponta (E2EE) no TalkByte

Fase 5 da frente LGPD (item "Avaliar criptografia ponta a ponta para modalidades compatíveis", seção 5 do documento de referência). **Estudo, não implementação.** O TalkByte **não tem E2EE hoje** e nenhum texto do produto, da documentação ou das minutas pode dizer o contrário. Nada aqui é parecer jurídico nem de criptografia aplicada: a escolha de protocolo e a revisão por especialista independente continuam PENDENTE_DE_VALIDACAO.

## Estado atual (verificado no código)

- Mensagens de canal, respostas, mensagens diretas e salas de comunidade ficam em texto no banco (`message.body`, `direct_message.body` e equivalentes). O servidor as lê para entregar, buscar, editar, apagar, moderar e exportar.
- Segredos TOTP e tokens de integração são cifrados em repouso por `secret-box.ts` com chave do servidor; isso protege contra vazamento do arquivo do banco, **não** contra quem opera o servidor.
- A CEZBYTE não tem tela, rota nem função para ler conversas (`tests/no-admin-conversation-access.test.ts`); isso é controle de produto, não criptografia. Quem tem acesso ao banco ou à memória do servidor vê o texto.
- Transporte: TLS depende da hospedagem (PENDENTE_DE_VALIDACAO); o desktop usa loopback.

## Modalidades candidatas

| Modalidade | Compatível com E2EE? | Observação |
|---|---|---|
| Mensagens diretas entre duas pessoas | Candidata principal | Dois participantes conhecidos; chaves por dispositivo; sem busca no servidor |
| Canais de workspace | Difícil | Muitos membros, entradas e saídas frequentes, convidados com validade, retenção por política do dono; exige chaves de grupo com rotação a cada mudança de membro |
| Salas de comunidade públicas | Não | O objetivo é ser legível por quem entra; E2EE não faz sentido |
| Remote Control e agentes de SI | Não, em geral | O texto precisa chegar ao modelo (local ou fornecedor); o canal Bridge já usa concessão de uso único, mas o conteúdo é processado em claro no destino |
| Posts do Feed e perfis | Não | Conteúdo público ou semipúblico por definição |

## Impactos por funcionalidade

**Busca.** Hoje a busca de mensagens roda no servidor (índices trigram, migração 1037). Com E2EE o servidor não vê texto: a busca teria de ser local no dispositivo (índice no cliente, só do que já foi baixado e decifrado) ou por técnicas de busca sobre dados cifrados, que vazam padrões de acesso e não são maduras para este produto. Resultado provável: busca apenas local, mais lenta e sem histórico de dispositivos novos.

**Moderação e denúncias.** Hoje denúncias de perfis e de posts se apoiam em conteúdo que o servidor pode mostrar ao responsável. Em mensagens diretas E2EE a CEZBYTE não conseguiria avaliar o conteúdo; só valeria o que a pessoa denunciante enviar voluntariamente (conteúdo e prova de autoria precisam ser verificáveis, o que é um desenho à parte). Bloqueio entre contas e limites de taxa continuariam, pois dependem de metadados.

**Recuperação.** Perder todos os dispositivos significa perder o histórico, a menos que haja backup de chaves (frase de recuperação guardada pela pessoa, ou custódia pela organização, que enfraquece a garantia). Redefinição de senha deixaria de recuperar o histórico. A exportação do titular (art. 18, V) e a portabilidade continuariam possíveis só pelo dispositivo que decifra.

**Retenção, exclusão e LGPD.** A retenção por workspace e o `deletion_ledger` operam sobre linhas; seguiriam funcionando sobre blobs cifrados, mas o servidor não distingue conteúdo, então "apagar mensagens com mais de N dias" valeria por data de criação, não por conteúdo. Pedidos de acesso do titular a conversas em que ele participou ficam com o próprio dispositivo. Pedidos judiciais: a CEZBYTE só teria metadados e blobs ilegíveis, o que deve ser dito com clareza nas políticas (PENDENTE_DE_VALIDACAO jurídico).

**Direitos do controlador empresarial.** O dono do workspace é o controlador; com E2EE nos canais ele perderia a capacidade técnica de exportar o conteúdo ou de atender uma ordem de preservação sem a colaboração dos dispositivos. Isso muda o quadro de poderes (`powersSection`) e o contrato com clientes (DPA). Por isso a recomendação inicial exclui canais de workspace.

**Integrações de SI.** Agentes e provedores precisam do texto em claro no destino. Uma mensagem E2EE nunca deveria ser enviada a um agente sem ato explícito da pessoa; o desenho teria de impedir encaminhamento automático e deixar claro, na tela, o que sai do envelope cifrado.

**Notificações e prévias.** Notificações com texto exigiriam decifrar no dispositivo; o servidor enviaria só um aviso genérico (já é a política atual para o conteúdo em notificações, a confirmar por item próprio).

**Multi-dispositivo.** Cada dispositivo teria sua chave; pareamento de dispositivo novo exige verificação (código de segurança comparável) e revogação deve rotacionar chaves. O Remote Control já tem pareamento e revogação que podem inspirar o fluxo, mas não substituem um protocolo de chaves.

**Custo e risco.** Implementar protocolo próprio é desaconselhável. A opção realista é adotar biblioteca e protocolo auditados (família Double Ratchet para DMs; MLS para grupos) mantidos por terceiros, o que adiciona dependências, hoje evitadas (`package.json` mínimo). Exige auditoria independente antes de qualquer alegação pública.

## Recomendação

1. **Não alegar E2EE** em nenhum material enquanto não existir, auditado, para a modalidade correspondente.
2. Se o dono quiser seguir, **começar só por mensagens diretas**, como recurso opcional por conversa ou por conta, com busca local, aviso claro de perda de histórico sem as chaves, e sem alterar canais, comunidades, Feed ou agentes.
3. Antes, decidir (dono e jurídico): custódia de chaves (nenhuma, pessoal ou organizacional), tratamento de denúncias em DMs cifradas, texto de poderes do administrador e cláusula de DPA para o caso de o controlador perder acesso ao conteúdo.
4. Manter o que já protege sem E2EE: ausência de leitura administrativa de conversas (provada em teste), cifra em repouso de segredos, retenção e exclusão registradas, TLS na hospedagem e acesso mínimo ao banco.

## Pendências (não são código)

- Decisão do dono sobre querer E2EE e para qual modalidade. — dono
- Escolha de protocolo, biblioteca e revisão criptográfica independente. — especialista contratado
- Texto de políticas e contratos para o caso de E2EE (poderes, denúncias, ordens judiciais, recuperação). — jurídico
