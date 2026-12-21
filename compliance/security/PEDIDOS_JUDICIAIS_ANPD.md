# Minuta · Procedimento para solicitações judiciais e da ANPD

Status: **PENDENTE_DE_VALIDACAO** (jurídico e dono da CEZBYTE). Procedimento técnico-operacional proposto; não é parecer jurídico. Item LGPD-183.

## Princípios

- O TalkByte guarda o mínimo. Prompts e respostas de IA não são guardados. A CEZBYTE não tem tela, rota nem função para ler mensagens de canais, diretas ou de comunidades (`tests/no-admin-conversation-access.test.ts`). Ordem que exija conteúdo é respondida com o que existe e a limitação técnica, nunca com acesso novo criado para isso.
- Nenhum dado é entregue por e-mail informal, telefone ou mensagem do aplicativo.
- Cada passo fica registrado no incidente ou no protocolo, sem copiar dados pessoais para o registro.

## Passos

1. **Receber**: só pelo canal oficial de privacidade (a definir pelo dono). Registrar data, órgão, número do processo ou ofício e prazo.
2. **Validar a autenticidade e a competência** com o jurídico: assinatura, órgão, base legal, escopo e prazo. Ordem sem validação não é atendida. Em dúvida, pedir esclarecimento por escrito.
3. **Delimitar o mínimo**: identificar a conta pelo identificador informado e listar quais categorias existem (consulte `compliance/lgpd/DATA_INVENTORY.md`). Entregar só o que a ordem exige e que o produto possui.
4. **Preservar** (quando a ordem pedir): bloquear a exclusão da conta e anotar o período no protocolo. A reaplicação de exclusões após restauração (`scripts/reapply-deletions.mjs`) deve ser conferida para não apagar o que está preservado.
5. **Extrair** com quem tem autorização, por consulta parametrizada, em arquivo cifrado, com a trilha do acesso. Usar a exportação da conta (`exportChunks`) como formato quando a ordem for sobre dados do titular.
6. **Entregar** pelo meio indicado pelo órgão ou por canal seguro; registrar o que foi entregue e o hash do arquivo.
7. **Avisar o titular** quando a lei e a ordem permitirem; do contrário, registrar o motivo do sigilo.
8. **Pedidos da ANPD** (fiscalização, relatório de impacto, incidente): responder pelo dono com o jurídico no prazo fixado, usando `compliance/security/INCIDENT_RESPONSE.md` para incidentes e `compliance/lgpd/RISCOS.md` como mapa técnico.
9. **Encerrar**: arquivar o protocolo (sem conteúdo), prazo de guarda a definir com o jurídico.

## Pendências

Contato oficial, responsável designado, prazos internos e modelo de resposta ao órgão: dono e jurídico.
