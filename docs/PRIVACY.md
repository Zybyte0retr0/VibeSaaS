# Inventário preliminar de dados

| Dados | Finalidade e origem | Retenção atual |
| --- | --- | --- |
| Nome, e-mail e hash de senha | Cadastro e autenticação, fornecidos pelo titular | Vida da conta. Exclusão pelo próprio titular em Configurações, com carência de 7 dias (cancelável com a senha); depois disso a conta é anonimizada |
| Cookie de sessão e hash | Autenticação no navegador e revogação | Validade de 24 horas. Limpeza de registros vencidos pendente |
| IP em memória e prefixo na trilha | Limitação de tentativas no servidor (memória); trilha de auditoria guarda só o prefixo (IPv4 /24, IPv6 /48) | Memória: janela de um minuto. Prefixo: ver retenção da trilha abaixo |
| Papel, membro e referência ao criador | Administração de acesso ao workspace | Vínculo até revogação. Metadados de convites permanecem para consulta |
| Conteúdo, autor e horários de mensagens | Comunicação, fornecidos por membros | Persistência local. Política de retenção e exclusão pendente |
| Identificador, nome e último contato do dispositivo | Identidade e disponibilidade, fornecidos pelo Bridge | Revogação bloqueia o token. Limpeza de histórico pendente |

Nenhum SDK de publicidade ou telemetria é usado nesta fase. O inventário, o fluxo de acesso, correção, exclusão e exportação de dados e a resposta a incidentes precisam de revisão antes da abertura a usuários. Avalie finalidade, base legal e fornecedores conforme a operação real. O inventário registra o comportamento observado do código.

## Foto de perfil (migração 1080)

| Dados | Finalidade e origem | Retenção |
| --- | --- | --- |
| Foto de perfil (imagem reconstruída, sem EXIF, GPS, XMP ou comentários; JPEG mantém só a orientação) | Identificação visual, enviada pela própria pessoa (opcional) | Até remover, trocar, limpeza pela moderação ou exclusão da conta. Cópias de segurança: até 35 dias. Vai na exportação da conta |

Vê a foto quem divide workspace, comunidade ou conversa direta com a pessoa, ou a vê no Feed; bloqueios valem nos dois sentidos. O navegador guarda a imagem por até 60 segundos (cache privado da sessão); remoção e bloqueio valem nele depois desse prazo. O `deletion_ledger` guarda só o identificador da versão apagada, para a restauração de um backup não devolvê-la.

## Retenção configurável (migração 1040)

Um agendador só (`apps/web/src/retention.ts`) roda a cada `TALKBYTE_RETENTION_INTERVAL_MINUTES` (padrão 10). Valor ausente ou inválido volta ao padrão; `0` desliga a tarefa onde indicado; valor abaixo do piso vira o piso. Cada tarefa tem trava consultiva própria e grava a CONTAGEM do que apagou em `retention_run` (sem dados pessoais). Todos os prazos abaixo são propostas técnicas, não prazos legais.

| Variável | Padrão | Piso | O que apaga | Situação |
| --- | --- | --- | --- | --- |
| (fixo) | sessão vencida há 1 h | | sessões expiradas | ligada |
| (fixo) | exclusão de conta pedida há 7 dias | | anonimização agendada pelo titular | ligada |
| `TALKBYTE_RETENTION_LOGIN_CHALLENGE_HOURS` | 24 | 1 | desafios de login vencidos | ligada |
| `TALKBYTE_RETENTION_TRUSTED_DEVICE_GRACE_DAYS` | 7 | 1 | dispositivos lembrados já vencidos | ligada |
| `TALKBYTE_RETENTION_CODE_MISS_DAYS` | 7 | 1 | registros de código errado (limitador) | ligada |
| `TALKBYTE_RETENTION_TRACKING_CODE_DAYS` | 90 | 30 | invalida o código de acompanhamento de solicitação pública encerrada (protocolo, datas e situação ficam) | ligada; 0 desliga |
| `TALKBYTE_RETENTION_FEED_IMPORT_DAYS` | 180 | 30 | log de importações do Feed pessoal (só contagens) | ligada; 0 desliga |
| `TALKBYTE_RETENTION_REQUEST_TEXT_DAYS` | 0 (desligada) | 365 | texto, contato e resposta de solicitações do titular encerradas | PENDENTE_DE_VALIDACAO (jurídico) |
| `TALKBYTE_RETENTION_AUDIT_DAYS` | 0 (desligada) | 180 | auditoria de moderação do Feed e de comunidades | PENDENTE_DE_VALIDACAO (Marco Civil e jurídico) |
| `TALKBYTE_RETENTION_AUDIT_TRAIL_DAYS` | 0 (desligada) | 180 | trilha de auditoria operacional (`audit_event`) | PENDENTE_DE_VALIDACAO (jurídico) |
| `TALKBYTE_RETENTION_FEED_ENTRY_DAYS` | 0 (desligada) | 90 | itens importados não favoritos do Feed pessoal | decisão de produto |
| `TALKBYTE_RETENTION_RUN_LOG_DAYS` | 400 | 90 | o próprio histórico de execuções | ligada |

O TalkByte não guarda registros de acesso a aplicação nem conteúdo de conversas por obrigação legal; qualquer prazo do Marco Civil, fiscal ou de incidentes (mínimo de 5 anos) fica PENDENTE_DE_VALIDACAO e, por isso, as tarefas que poderiam tocar nesses registros nascem desligadas. Mensagens e posts apagados pelo titular ou na exclusão da conta entram no registro de exclusões (`deletion_ledger`, só tipo e identificador) para não voltarem numa restauração; o registro não tem prazo de expiração, porque expirá-lo reabriria a janela de ressurgimento enquanto existir backup antigo.

## Passkey como fator forte dos acessos privilegiados (migração 1053)

Responsáveis de privacidade e moderadores do Feed precisam de um segundo fator forte: a verificação em duas etapas ativa OU ao menos uma passkey (a passkey sempre exige PIN ou biometria do aparelho). A sessão em uso também precisa ter sido aberta com um desses fatores; sessão só de senha ou de dispositivo lembrado não dá acesso. Dado novo: `session.auth_method`, um rótulo de como a sessão foi aberta (password, trusted, totp ou passkey), apagado com a sessão. Nenhum dado biométrico ou chave privada é guardado. A troca do token a cada 6 horas continua (decisão do dono).

## Lacunas: segredos em prompts, portabilidade, exclusão e representantes (sem migração)

**Prompts de IA.** `/agent/start` confere o texto no servidor (`secret-scan.ts`). Credenciais (chave privada, tokens da AWS, GitHub, Slack e de API, JWT, cabeçalho Bearer, URL com senha, atribuição de senha ou token) bloqueiam o envio (volta ao chat com aviso; o texto não é guardado nem devolvido). CPF e CNPJ (com dígitos verificadores), cartão (Luhn), e-mail e telefone são trocados por `[mascarado: tipo]`, salvo a caixa "Enviar sem mascarar". Mascarar um trecho é anonimização só dele: o restante do texto pode ainda identificar alguém; o texto original não vira anônimo. Chaves e dados pessoais nunca entram no log nem na trilha.

**Portabilidade.** `POST /settings/export` aceita `mode` (`access` ou `portability`) e `section` repetido. Portabilidade traz só o que a pessoa forneceu (mensagens, publicações, comentários, curtidas, salvos, quem segue, bloqueios, skills e Feed) e omite sessões, alertas, consentimentos, solicitações, passkeys, seguidores e participação em workspaces. O arquivo informa `mode`, `sections_included` e `sections_omitted`. Senha, segundo fator, limite de 3 por hora e alerta ao titular não mudam.

**Exclusão.** A zona de perigo mostra o que é apagado, o que é anonimizado e o que permanece (mensagens como Conta removida, trilha sem conteúdo, registro da exclusão, backups até o vencimento). O enquadramento no art. 16 está PENDENTE_DE_VALIDACAO.

**Representantes.** Nenhum documento é coletado. O pedido parte da conta do titular; sem conta, o canal público aceita só pedidos que não expõem dados e o responsável contata o titular por meio já conhecido.

**Conteúdo fora do banco.** O service worker guarda apenas a página offline e o CSS público. A notificação do navegador tem título fixo. Todo link externo do Feed usa `rel="noreferrer noopener"`.

## Fase 7: rotação do token, alertas de segurança, passkey nas ações sensíveis e cookies (migrações 1050 a 1052)

**Token de sessão.** Trocado a cada 6 horas de uso e depois de trocar a senha, ligar ou desligar a 2FA ou criar ou remover uma passkey (essas três últimas e a 2FA também encerram as outras sessões), sem ampliar as 24 horas da sessão. O token antigo vale 30 segundos (requisições em voo e conexões ao vivo). Se reaparecer depois disso, o servidor entende que o cookie foi copiado, encerra as sessões daquele navegador, grava `session.reuse_detected` na trilha e avisa a conta. Dado novo: uma família (identificador aleatório), a data de emissão e, nas linhas trocadas, o hash do sucessor e a data, por até 2 dias depois do vencimento.

**Alertas de segurança.** Finalidade: segurança da conta e aviso ao titular (art. 6, VII e art. 46; base PENDENTE_DE_VALIDACAO). Dados: tipo do alerta, hora e, só no aviso de novo acesso, o rótulo resumido do navegador e o prefixo da rede (IPv4 /24 ou IPv6 /48), os mesmos que a lista de sessões e a trilha já usam. Para saber se um aparelho é novo guarda-se apenas um SHA-256 do par rótulo e prefixo (no máximo 50 por conta), sem o rótulo nem o IP. Prazo: alertas por 90 dias e impressões digitais por 180 dias sem uso, apagados pelo agendador; a exclusão da conta apaga tudo e a exportação inclui os alertas. Não há e-mail: o aviso é uma faixa no topo das páginas e a página Configurações, Alertas de segurança.

**Passkey nas ações sensíveis.** Quem tem passkey pode prová-la (com verificação do usuário) no lugar do código do aplicativo ao exportar os dados, agendar a exclusão, trocar a senha, desativar a 2FA, parear um Bridge e conceder o papel de administrador. A concessão (conta, sessão, finalidade, validade de 5 minutos) é apagada ao ser usada. A senha continua exigida.

**Cookies.** Apenas os estritamente necessários, todos HttpOnly e de primeira parte: sessão (até 24 horas), login pendente (5 minutos, só com 2FA) e dispositivo lembrado (30 dias, só se marcado). Não há cookie opcional, então não existe banner de consentimento; a central de privacidade lista cada cookie e o armazenamento do navegador (aparência e cache offline). Não há script, pixel nem fonte de terceiros (CSP `default-src 'none'`, testado em `tests/cookies.test.ts`).

**Cópia externa da ponta da trilha.** Defina `TALKBYTE_AUDIT_HEAD_FILE` com um caminho absoluto, de preferência em outro disco ou máquina ou somente leitura para o usuário do banco. O agendador acrescenta uma linha `sequência hash hora` cada vez que a ponta avança e antes de escrever confere todas as linhas contra o banco; a tela `/settings/privacy/audit/verify` e `node scripts/verify-audit-chain.mjs` mostram o estado. Linhas removidas pela retenção da trilha aparecem como "removidas pela retenção", não como adulteração. Se o estado for "final cortado" ou "hash alterado", trate como incidente: o arquivo não é sobrescrito.

| Dado | Base e prazo | Observação |
|---|---|---|
| Alerta de segurança (`security_alert`) | segurança da conta; 90 dias | detalhe curto; sem e-mail |
| Impressão digital de aparelho (`account_seen_device`) | segurança da conta; 180 dias sem uso | só SHA-256 |
| Concessão de passkey (`account_stepup_grant`) | autenticação; 5 minutos ou até o uso | sem dado da passkey |
| Cópia externa da ponta da trilha (`TALKBYTE_AUDIT_HEAD_FILE`) | integridade da trilha; até o dono apagar | só sequência, hash e hora |

## Recuperação de conta (migração 1079)

Guarda-se o SHA-256 com sal da chave e do código, as datas e o estado. A exportação traz só datas e estado. A exclusão da conta apaga tudo; código vencido sai pelo agendador. Finalidade: segurança e recuperação da conta (base PENDENTE_DE_VALIDACAO).

## Fase 6: passkeys, integridade da trilha e revogação emergencial (migrações 1047 a 1049)

**Passkeys.** Opcionais, em Configurações, Segurança. O servidor guarda só dado público: identificador da credencial, chave pública, contador, rótulo (você escolhe; padrão "Navegador em Sistema"), datas e se a passkey é sincronizada. A chave privada e qualquer dado biométrico ficam no aparelho; o TalkByte nunca os recebe. Finalidade: autenticação (art. 7, V, execução do serviço; PENDENTE_DE_VALIDACAO). Prazo: até você remover ou excluir a conta; o desafio de login dura 5 minutos. A exportação dos dados lista rótulo e datas, sem credencial nem chave. Trocar a senha não apaga passkeys: elas não derivam da senha, e quem só sabe a senha não as possui. No app desktop e em acesso por IP o navegador não oferece WebAuthn (o rpId é o nome do host e não pode ser IP); use `http://localhost:3000` ou o endereço https do servidor.

**Integridade da trilha.** Cada evento novo guarda o hash do anterior e o próprio; a verificação aponta o primeiro elo quebrado. Dados: os mesmos da trilha, mais três colunas de hash.

**Revogação emergencial.** Dado tratado: o próprio ato (quem revogou, alcance, contagens, hora) na trilha e, se informado, na linha do tempo do incidente. Sem dados pessoais da conta afetada além do identificador.

| Dado | Base e prazo | Observação |
|---|---|---|
| Passkey (`account_passkey`) | autenticação; até remover ou excluir a conta | sem chave privada nem biometria |
| Desafio de passkey | 5 minutos, uso único | apagado ao usar e pela retenção (tarefa `passkey_challenge`) |
| Hash da cadeia (`audit_event`) | integridade da trilha | segue o prazo da trilha; a retenção apaga o começo e o primeiro elo restante vira âncora |
| Ato de revogação emergencial | art. 37 e 48 | `emergency.revoke` e evento `revocation` do incidente |

## Fase 5: incidentes do workspace, convidados, idade mínima e backups (migrações 1044 a 1046)

**Incidentes do workspace e aviso ao controlador (modelo B).** No workspace de empresa o dono é o controlador. Em `/workspace-privacy` ele registra e acompanha os incidentes do próprio workspace (mesmos campos e regras da plataforma: categorias e contagens, sem dados pessoais; guarda mínima de 5 anos, PENDENTE_DE_VALIDACAO) e decide o que comunicar à ANPD e aos titulares; a CEZBYTE não lê esse registro. Quando um incidente da plataforma afeta workspaces, os responsáveis de privacidade (2FA ativa) marcam os workspaces e escrevem uma mensagem ao dono; o aviso aparece no painel e na central, e o dono registra a ciência (uma vez). O prazo de ciência é de referência (padrão 2 dias úteis, `TALKBYTE_INCIDENT_ACK_BUSINESS_DAYS`, PENDENTE_DE_VALIDACAO com o contrato). O sistema não envia e-mail: o aviso só existe dentro do TalkByte; o canal real (e-mail, telefone) e o prazo contratual dependem de dados e decisão da CEZBYTE.

**Convidados com validade.** O convite de convidado aceita validade de 1 a 365 dias (contada da aceitação) e dono ou administrador ajusta a validade depois. O agendador de retenção remove o convidado vencido (dado: associação ao workspace; guarda: nenhuma) e registra `member.expire` (conta, workspace e hora, sem nome nem e-mail). O acesso de leitura e escrita acaba no instante do prazo (migração 1073); só a remoção da linha e o registro têm atraso de até o intervalo do agendador (padrão 10 minutos). Mudar um papel para convidado exige validade. Mudar o papel tira a validade.

**Relatório do painel.** Contagens do próprio workspace (papéis, 2FA, convites abertos, pedidos por situação, incidentes, convidados com validade), sem dados pessoais.

**Crianças e adolescentes (art. 14).** O TalkByte não coleta data de nascimento nem documento. O cadastro exige a declaração "Declaro ter pelo menos N anos de idade." (`TALKBYTE_MIN_AGE`, 10 a 21, padrão 18). A declaração fica no histórico imutável de consentimentos (finalidade `age_declaration`, versão `min-N`) e entra na exportação do titular. Contas anteriores veem a pergunta no próximo login e na central; "Agora não" segue sem bloquear. Declarar não verifica idade. PENDENTE_DE_VALIDACAO (jurídico): o valor da idade mínima, a adequação ao art. 14 da LGPD e ao ECA Digital, o tratamento de contas de menores já existentes e a eventual verificação proporcional.

**Backups.** Backup é cópia de dados pessoais e precisa de prazo. `node scripts/prune-backups.mjs --dir CAMINHO_ABSOLUTO --days 35 --keep 3` simula; `--apply` apaga arquivos de backup (nome com o prefixo `talkbyte`, extensões `.dump`, `.sql`, `.sql.gz`, `.tar`, `.tar.gz`, `.tgz`, `.bak`, `.backup`, `.zst`) mais velhos que o prazo, sempre preservando os mais recentes. O prazo definitivo, cópias externas e a imutabilidade delas são PENDENTE_DE_VALIDACAO (dono e jurídico). Os incidentes não entram em expurgo: a guarda de 5 anos vale. Depois de restaurar qualquer backup, reaplique as exclusões: `node scripts/reapply-deletions.mjs --all` (ou abra o servidor com `TALKBYTE_DELETION_LEDGER_FILE` apontando para um arquivo FORA da pasta de backups; o expurgo recusa a pasta que o contenha).

No banco local (PGlite), o backup automático e a restauração estão em [BACKUP.md](BACKUP.md): 35 dias, no mesmo computador, com o registro de exclusões mantido sozinho. O prazo segue PENDENTE_DE_VALIDACAO.

Restauração manual (PostgreSQL ou cópias feitas por fora): pare o servidor; rode `node scripts/reapply-deletions.mjs` sobre o banco atual, com `TALKBYTE_DATA` e `TALKBYTE_DELETION_LEDGER_FILE` iguais aos do servidor, para gravar o registro completo; restaure o backup (no PGlite, a pasta de dados inteira, com `server-secret.key` e `feed-images`); rode o comando de novo com `--all`, ou abra o servidor com a variável definida.

| Dado | Base e prazo | Observação |
|---|---|---|
| Incidente do workspace | art. 48, guarda mínima de 5 anos (PENDENTE_DE_VALIDACAO) | sem expurgo automático |
| Aviso ao dono (`incident_workspace`) | mesma guarda do incidente | só a ciência muda |
| Associação de convidado vencido | sem acesso no vencimento; linha removida na varredura seguinte | trilha `member.expire` |
| Declaração de idade | comprovação de consentimento (art. 8, §2) | `consent_record`, apagada com a conta |
| Backups | prazo PENDENTE_DE_VALIDACAO (referência: 35 dias) | automático no banco local ([BACKUP.md](BACKUP.md)); `scripts/prune-backups.mjs` para os demais |

## Painel do controlador do workspace (fase 4, migração 1043)

O dono do workspace é o controlador dos dados das conversas; o TalkByte atua como operador. No painel `/workspace-privacy` ele vê os pedidos LGPD do workspace com prazos, escolhe a retenção de mensagens (padrão: manter para sempre; opcional: apagar mensagens de canal e respostas de thread com mais de N dias, de 30 a 3650, com aviso de 7 dias e banner para todos os membros), exige 2FA de membros e administradores (o dono é isento), exporta os dados do workspace (senha e 2FA) e consulta a trilha do workspace (sem conteúdo). Mensagens diretas ficam fora de qualquer política do dono. O quadro de poderes por papel está na central de privacidade e no painel; a minuta jurídica está em `compliance/legal/WORKSPACE_ADMIN_POLICY.md` (PENDENTE_DE_VALIDACAO).

| Dado | Base e prazo | Observação |
|---|---|---|
| Mensagens de canal e threads | instrução da organização controladora; padrão sem prazo | `message_retention_days` por workspace; exclusão registrada no `deletion_ledger` |
| Trilha do workspace | segurança e prestação de contas (art. 37 e 46) | `audit_event.workspace_id`; prazo geral PENDENTE_DE_VALIDACAO |

## Incidentes, trilha de auditoria e conversas (fase 3, migrações 1041 e 1042)

**Incidentes.** O registro de incidentes (`/settings/privacy/incidents`, só responsáveis com 2FA) guarda categorias de dados e quantidades de titulares, nunca as pessoas nem conteúdo. A linha do tempo é imutável e nenhum incidente se apaga: o mínimo de 5 anos de guarda (PENDENTE_DE_VALIDACAO) vale acima de qualquer variável `TALKBYTE_RETENTION_*`, e a retenção não tem tarefa para essas tabelas. Prazo de referência de comunicação: 3 dias úteis da ciência, em `TALKBYTE_INCIDENT_NOTICE_BUSINESS_DAYS` (1 a 30; PENDENTE_DE_VALIDACAO, sem feriados). Plano e modelos: `compliance/security/`.

**Trilha de auditoria.** `audit_event` registra ator (id da conta), ação, tipo e identificador do alvo, resultado, hora, id de correlação da requisição e prefixo do IP (IPv4 /24, IPv6 /48, após `TALKBYTE_TRUSTED_PROXIES`). Não registra senhas, tokens, e-mails, mensagens, prompts nem arquivos; a tabela não tem campo de texto livre. A tela `/settings/privacy/audit` (responsáveis com 2FA) filtra por ação, conta, resultado, datas e correlação, com paginação por cursor, e a própria consulta fica registrada. Retenção opcional pela variável acima (padrão desligada, piso de 180 dias).

**Leitura de conversas pela CEZBYTE.** Não existe tela, rota nem função para a equipe da CEZBYTE ler mensagens de canais, mensagens diretas ou salas de comunidade de que não participa (provado em `tests/no-admin-conversation-access.test.ts`). Se um dia houver acesso excepcional, ele exigirá justificativa, autorização e trilha, e a central de privacidade será atualizada antes. O acesso direto ao banco de dados pela infraestrutura é um controle operacional fora do produto (PENDENTE_DE_VALIDACAO com o dono).

## Chats de IA (migração 1067)

Finalidade: conversar com as próprias IAs pelo TalkByte. Sem histórico (padrão), perguntas e respostas ficam só em memória. Com o histórico ligado pelo dono em um chat, `agent_chat_message` guarda o envio e a resposta completa por 7, 30 ou 90 dias; o dono desliga e apaga quando quiser. Entram na exportação (`ai_chats`, `ai_chat_messages`), saem na exclusão da conta e do workspace, e não aparecem na auditoria nem nos avisos.

## Aparelhos ligados (celular)

Guardados: nome do aparelho, hash do cookie próprio, computadores permitidos, datas e último uso; o código de vínculo só como hash, por 5 minutos. Saem ao revogar o aparelho ou o computador, na exclusão da conta, após 90 dias sem uso e, para pedidos sem resposta, em 5 minutos pela retenção. Entram na exportação (`linked_phones`), sem hashes.


## Ligação de voz (sem migração)

| Dados | Finalidade | Retenção |
| --- | --- | --- |
| Áudio do microfone | Conversa em tempo real, direto entre os navegadores dos participantes (cifrado); não passa pelo servidor | Não é gravado |
| Endereço IP e candidatos de rede | Conectar os participantes; **visíveis aos outros participantes** (e ao TURN configurado, se houver). Aviso na tela antes de entrar | Memória do servidor até a entrega; fora de log e trilha |
| Quem está em cada ligação, nome, mudo | Mostrar os participantes a quem pode escrever naquele canal ou conversa | Só enquanto dura a ligação |

Sem banco, portanto nada a exportar ou excluir. Nenhum STUN ou TURN de terceiros por padrão. Detalhes em [LIGACAO](LIGACAO.md).
