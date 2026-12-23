# Recuperação de conta sem e-mail

O TalkByte não usa e-mail nem SMS. Uma conta volta a ser acessível por três caminhos, todos em **Perdi o acesso** (`/recover`, na tela de entrada).

## Chave de recuperação da pessoa

- 140 bits, 28 caracteres sem I, L, O e U, em grupos de 4. Gerada no cadastro e mostrada uma vez (copiar, baixar em texto, "guardei"). O banco guarda só o SHA-256 com sal.
- Usar: e-mail ou usuário, chave e senha nova. Numa só transação a senha muda; 2FA e passkeys saem; sessões, dispositivos lembrados, celulares ligados, computadores, pareamentos, avisos push e convites de administrador pendentes são encerrados; a chave usada deixa de valer e outra é mostrada. Há alerta na conta e registro na trilha, sem segredo.
- Criar ou trocar em Configurações pede a senha e, com 2FA, o código. Nunca por celular ligado. Com a chave atual, vale na hora. Sem ela (inclusive conta antiga, sem chave), só depois de **7 dias**, com aviso em todas as sessões e botão "Não fui eu". Exceção: a sessão que gerou uma chave ainda não confirmada pode gerar outra na hora.
- Qualquer sessão da conta pode cancelar um pedido em espera. Trocar a senha e a revogação emergencial também cancelam.

## Código do responsável do servidor (só conta sem chave confirmada)

```sh
node scripts/recovery-code.mjs --user nome-de-usuario --reason senha-esquecida
node scripts/recovery-code.mjs --account ID --reason senha-esquecida --confirm "RECUPERAR 1a2b3c4d"
```

Rode na máquina do servidor (com PGlite, pare o servidor antes; o aviso aparece quando ele voltar). Não há tela nem rota web. Motivos aceitos: `senha-esquecida`, `2fa-de-terceiro`, `aparelho-perdido`, `outro`. O código aparece uma vez, só vale depois de 72 h (`--wait-hours`, mínimo 24) e vence 48 h depois (`--valid-hours`). A conta recebe aviso com "Não fui eu" e a trilha registra o motivo.

### Antes de emitir, confirme quem é a pessoa

1. O pedido precisa chegar por um canal que você já conhecia antes dele (presencialmente, telefone ou contato já cadastrado na empresa). Não use um contato informado no próprio pedido.
2. Retorne o contato por esse canal e confirme dois fatos da conta que um estranho não saberia (workspace, quando começou a usar, com quem conversa). Nunca peça a senha.
3. Na dúvida, não emita. Entregue o código só à pessoa, por esse mesmo canal.

## Limitações

- Quem perdeu a senha **e** a chave confirmada não tem caminho: o responsável não substitui a chave.
- Quem já está dentro da conta pode cancelar o código do responsável com "Não fui eu". Se isso acontecer com um invasor, encerre as sessões (`scripts/emergency-revoke.mjs`) e fale com a pessoa; o invasor com a senha ainda consegue entrar de novo.
- Restaurar um backup antigo traz a senha e a 2FA daquela data. A chave já usada ou o pedido cancelado são apagados de novo por `scripts/reapply-deletions.mjs` **se** o registro externo de exclusões (`TALKBYTE_DELETION_LEDGER_FILE`) estiver atualizado. Sem ele, podem voltar a valer.
- No app instalado no Windows o script acha o banco do perfil (ou `TALKBYTE_DATA`), mas precisa do código-fonte e do Node 24, com o app fechado.
