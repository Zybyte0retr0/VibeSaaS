# Minuta · Poderes do administrador do workspace e limites de privacidade

Status: **PENDENTE_DE_VALIDACAO** (jurídico e dono da CEZBYTE). Esta minuta descreve o que o código faz hoje (fase 4 da LGPD); não é parecer jurídico. O texto exibido no aplicativo está em `apps/web/src/workspace-policy-views.ts` (`powersSection`) e é conferido por `tests/workspace-policy.test.ts`.

## 1. Papéis

- **Organização (dono do workspace)**: controladora dos dados tratados no workspace. A CEZBYTE presta o serviço como operadora (papel a confirmar por contrato: PENDENTE_DE_VALIDACAO).
- **Dono**: lê os canais e threads como qualquer membro; convida, muda papéis (inclusive administrador), remove pessoas; define retenção de mensagens e 2FA obrigatória; exporta os dados do workspace; responde pedidos LGPD do workspace; vê a trilha do workspace (metadados).
- **Administrador**: cria canais, convida e remove membros e convidados e muda o papel deles. Não promove administradores, não mexe em outro administrador, não vê pedidos LGPD, trilha nem exportação.
- **Membro e convidado**: leem os canais (o membro também escreve); editam e apagam só as próprias mensagens.

## 2. Limites

- Mensagens diretas são privadas entre os dois participantes; nem o dono, nem administradores, nem a retenção do workspace as alcançam.
- Ninguém apaga ou edita mensagem alheia.
- O dono não vê e-mail, senha, sessões nem dispositivos dos membros, nem quem exatamente está sem 2FA (só a contagem).
- A equipe da CEZBYTE não tem tela, rota nem função para ler mensagens de canais, diretas ou de comunidades. Responsáveis de privacidade veem metadados da trilha e o texto das solicitações de titulares.
- Acesso excepcional futuro exigirá justificativa e deixará trilha, com aviso prévio nesta política.

## 3. Retenção e 2FA (decisões do dono)

- Retenção opcional de 30 a 3650 dias; torná-la mais rígida só vale 7 dias depois do aviso a todos os membros. Prazos legais ou contratuais mínimos são responsabilidade da organização (PENDENTE_DE_VALIDACAO).
- 2FA obrigatória para membros e administradores; o dono é isento para nunca ficar trancado fora.

## 4. Pontos para o jurídico

Papéis controlador e operador por contrato (DPA); prazo da trilha; texto do aviso aos membros; necessidade de aviso aos membros ao entrar no workspace; guarda mínima aplicável às mensagens.
