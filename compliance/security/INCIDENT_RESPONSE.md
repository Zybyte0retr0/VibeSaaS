# Plano de resposta a incidentes · TalkByte

Minuta técnica da fase 3 do programa LGPD (seção 13 de `compliance/TalkByte_LGPD_Claude_Duet.md`). Não é parecer jurídico. Tudo que depende do jurídico ou de dados reais da CEZBYTE está marcado PENDENTE_DE_VALIDACAO e não deve ser tratado como decidido. Nenhuma comunicação real sai deste documento: quem comunica são os responsáveis autorizados pela CEZBYTE.

## 1. Onde o incidente é registrado

O registro vive no próprio TalkByte, em `/settings/privacy/incidents`, e só abre para contas listadas em `TALKBYTE_PRIVACY_OFFICERS` com a verificação em duas etapas ativa (conferida no servidor em cada operação; sem 2FA a tela explica como ativar). O registro guarda tipo, gravidade, categorias de dados e quantidade de titulares, critérios de risco, decisões de comunicar ou não (com justificativa), contenção, prazos e lições. **Nunca** guarda nomes, e-mails, CPF, conteúdo de conversas, prompts ou arquivos: o servidor recusa texto com e-mail, CPF ou telefone. Detalhes de titulares ficam no sistema de investigação da CEZBYTE, fora do TalkByte e fora do Git.

A linha do tempo é imutável (o banco recusa UPDATE e DELETE) e nenhum incidente pode ser apagado: a guarda mínima de cinco anos vem do documento de referência (PENDENTE_DE_VALIDACAO: conferir o prazo exato e obrigações adicionais). A retenção automática da fase 2 não toca nessas tabelas. Um expurgo depois do prazo exige procedimento próprio revisado pelo jurídico.

## 2. Papéis e canais

| Papel | Quem | Canal |
|---|---|---|
| Responsável de privacidade (abre e conduz o registro) | PENDENTE_DE_VALIDACAO: o dono indica as contas de `TALKBYTE_PRIVACY_OFFICERS` | tela de incidentes; alerta na central de privacidade |
| Encarregado (DPO) | PENDENTE_DE_VALIDACAO: aplicabilidade e indicação (LGPD-025) | a definir |
| Engenharia (contenção técnica) | PENDENTE_DE_VALIDACAO: nomes e plantão | a definir |
| Jurídico (decisão de comunicar, texto oficial) | PENDENTE_DE_VALIDACAO | a definir |
| Direção (escalonamento) | PENDENTE_DE_VALIDACAO | a definir |
| Clientes controladores (workspaces de empresa) | contatos do contrato, PENDENTE_DE_VALIDACAO | modelo B |

## 3. Fases

1. **Detecção e triagem.** Qualquer pessoa da equipe que suspeitar de acesso indevido, exposição, perda ou alteração de dados avisa o responsável de privacidade. O responsável **abre o incidente na hora**, sem esperar ter todos os detalhes: informe só o que se sabe e o momento em que a equipe tomou ciência. Os prazos de referência de comunicação contam dessa ciência e são fixados na abertura.
2. **Classificação.** Tipo (acesso não autorizado, exposição, credenciais, perda ou destruição, alteração, indisponibilidade, fornecedor, outro) e gravidade (baixa, média, alta, crítica). Pode ser revista; cada revisão fica na linha do tempo.
3. **Contenção.** Registre o que foi feito e a situação (sem contenção, em andamento, contido). Meios que o produto já oferece: **revogação emergencial** (`/settings/privacy/emergency`, ou `node scripts/emergency-revoke.mjs --account ID --confirm "REVOGAR <8 primeiros do id>"` / `--all --confirm "REVOGAR TODAS"` com o aplicativo parado; encerra sessões, dispositivos lembrados, logins pendentes e dispositivos do Bridge, opcionalmente passkeys de uma conta, registra na trilha e, com o código do incidente, na linha do tempo; não troca senhas), encerrar sessões de uma conta (central de privacidade e Configurações), revogar dispositivos do Bridge (`/devices`), apagar dispositivos lembrados, trocar a chave do servidor conforme `docs/SECURITY_AUDIT.md` (roteiro de rotação) e suspender publicações de uma conta (bloqueio de dados, art. 18, IV). Revogação emergencial em massa de credenciais não tem botão único: o roteiro de emergência fica PENDENTE_DE_VALIDACAO com a engenharia.
4. **Dados e titulares afetados.** Marque as categorias (identificação, contato, autenticação, conteúdo, uso, workspace, Remote Control, solicitações LGPD) e informe a quantidade de titulares, exata ou estimada, ou "desconhecida". Só números.
5. **Avaliação de risco.** Marque os critérios que se aplicam e conclua se há risco ou dano relevante aos titulares, com fundamentação. Os critérios de referência da Resolução CD/ANPD nº 15/2024 aparecem na tela sem números: dados sensíveis; crianças, adolescentes ou idosos; dados financeiros; dados de autenticação em sistemas; sigilo legal, judicial ou profissional; larga escala. PENDENTE_DE_VALIDACAO: o jurídico confere a lista e o texto exatos contra a Resolução vigente antes de a tela ser tratada como método oficial.
6. **Decisão de comunicar.** Duas decisões separadas, cada uma com justificativa quando for "não comunicar": à ANPD e aos titulares. O responsável não decide sozinho no mundo real: a decisão registrada reflete a do jurídico e da direção. Clientes controladores (workspaces de empresa) recebem aviso pelo modelo B; o prazo contratual para isso é PENDENTE_DE_VALIDACAO.
7. **Prazos e alerta.** Referência: três dias úteis a partir da ciência, `TALKBYTE_INCIDENT_NOTICE_BUSINESS_DAYS` (1 a 30, padrão 3). Contam só sábados e domingos como não úteis; feriados não entram na conta, então confira o calendário. PENDENTE_DE_VALIDACAO: regra de contagem, eventual prazo diferenciado de pequeno porte (Res. CD/ANPD 2/2022) e o que dispara o prazo. A central de privacidade mostra incidentes abertos e comunicações vencidas ou a menos de um dia do vencimento.
8. **Comunicação.** Feita fora do TalkByte pelos responsáveis autorizados (modelos em `INCIDENT_TEMPLATES.md`). Depois de enviar, registre "comunicação realizada" com uma referência curta (protocolo do envio, sem dados pessoais). O sistema não envia nada sozinho.
9. **Erradicação e recuperação.** Correção da causa, restauração de serviço e verificação. Registre anotações na linha do tempo. A restauração de backups reaplica o registro de exclusões da fase 2 (`docs/POSTGRES_COMPATIBILITY.md`).
10. **Encerramento e lições.** O incidente só encerra com risco avaliado, contenção concluída, as duas decisões registradas e, onde a decisão foi comunicar, a comunicação registrada. Registre as lições (causa, o que mudar). Depois, o registro é congelado.
11. **Exportação.** Cada incidente exporta em JSON (schema `talkbyte.incident.v1`) para envio manual à ANPD, ao controlador ou ao jurídico. A exportação entra na linha do tempo e nunca inclui dados pessoais.

## 4. Evidências

Preserve o mínimo necessário e de forma proporcional: capturas de tela, logs e arquivos de investigação ficam em local restrito da CEZBYTE, fora do repositório, com acesso controlado (PENDENTE_DE_VALIDACAO: local, responsável e prazo). A trilha de auditoria do TalkByte (`/settings/privacy/audit`) ajuda a reconstruir quem fez o quê, com id de correlação por requisição, e nunca contém conteúdo de mensagens, prompts, senhas ou tokens.

## 5. Simulação

A simulação com dados fictícios é um teste automatizado de ponta a ponta (`tests/incidents.test.ts`, "simulação"): abre um incidente com ciência há 10 dias, confere o alerta de prazo vencido, tenta encerrar cedo, classifica, avalia risco, contém, decide comunicar à ANPD e aos titulares, registra as comunicações, encerra com lições e exporta o JSON. Faça também um exercício de mesa com a equipe real, pelo menos uma vez por ano (PENDENTE_DE_VALIDACAO: calendário).

## 6. O que continua pendente

- Nomes, contatos e plantão (seção 2).
- Texto oficial da Resolução CD/ANPD nº 15/2024: critérios, prazo, forma de contagem, conteúdo mínimo da comunicação e guarda.
- Contratos com clientes controladores: prazo e forma do aviso (modelo B).
- Procedimento de expurgo depois do período de guarda.
- Roteiro de revogação emergencial em massa.
