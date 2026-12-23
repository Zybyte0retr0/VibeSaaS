# Modelo de ameaças

A tabela e a seção "Situação em 22/12/2026" valem para a `main`. As seções seguintes registram cada etapa como foi avaliada na época.

Os ativos são e-mails, hashes de senha, sessões, segredos de 2FA e passkeys, mensagens, publicações, dados de privacidade e a trilha de auditoria. O navegador é uma origem não confiável. O servidor autentica e autoriza ações antes de acessar o PostgreSQL embarcado. O diretório de dados pertence ao ambiente que executa a aplicação.

| Ameaça | Controle implementado | Risco residual |
| --- | --- | --- |
| Acesso de outra conta a um canal | Consultas escopadas pelo workspace autenticado, teste HTTP de leitura e escrita | Revisar isolamento no banco antes de adicionar papéis e serviços |
| Comprometimento de senhas e sessões | scrypt com salt, sessão aleatória com hash no banco, rotação, expiração e revogação; 2FA TOTP e passkeys; alertas de segurança | 2FA é opcional para contas comuns e não há recuperação por e-mail. Use TLS fora do loopback |
| Força bruta | Limite por IP em memória e limite por conta no banco (`login-limit.ts`) | O limite por IP é local ao processo. Atrás de proxy, configure `TALKBYTE_TRUSTED_PROXIES` |
| CSRF e XSS | Origem exata em POST, cookie SameSite e HttpOnly, saída escapada, CSP; HSTS com origem pública https | Preservar os controles em novas telas e envios |

| Comprometimento de senhas e sessões | scrypt com salt (N=2^17, formato versionado), identificadores aleatórios de sessão, hash da sessão no banco, expiração e logout revogável | Autenticação sem MFA ou recuperação. Use TLS fora do loopback |
| Força bruta | Limite por IP e validação de tamanho | Limite em memória e local ao processo. Atrás de proxy, o IP do proxy compartilha o limite |
| CSRF e XSS | Origem exata em POST, cookie SameSite e HttpOnly, saída escapada, CSP | Preservar os controles ao adicionar JavaScript, uploads e APIs |
| Segredos no Git | Exclusões preventivas e Gitleaks | Rotacionar credenciais expostas e tratar o histórico conforme a política do repositório |
| Exposição de dados locais | Diretório ignorado pelo Git, sem conteúdo de mensagens nos logs, segredos de 2FA cifrados, retenção e exclusão de dados | Mensagens sem cifra em repouso; backups dependem do operador |
| Execução remota | Só geração de texto pelo Bridge, com aprovação no computador e concessão de uso único | Adaptadores com ferramentas exigem nova avaliação |

A implantação pública ainda exige avaliação de privacidade, limites de carga, verificação de conta e revisão da autenticação e do isolamento.

Na colaboração, o papel é avaliado no servidor e as consultas têm escopo de workspace. Apenas proprietários gerenciam convites, membros e dispositivos. Convites e códigos de pareamento são imprevisíveis, de uso único e persistidos somente por hash. A autorização de SSE é revalidada com a sessão e o canal em cada leitura. O Bridge guarda o token em arquivo privado e não executa solicitações remotas nesta fase. A remoção de um membro revoga o acesso subsequente ao canal. Mensagens já entregues ao cliente podem permanecer com o usuário que as recebeu.

Sessões de diagnóstico revalidam a identidade do dispositivo e a revisão esperada em cada transição. Há unicidade de sessão ativa por dispositivo e unicidade de sequência por sessão. As transições publicam eventos duráveis na mesma operação. O navegador precisa da sessão do proprietário para ler o stream. A revogação bloqueia decisões com a credencial antiga e fecha o stream com o estado revogado. O diagnóstico não recebe argumentos de execução. A confirmação no cliente oficial depende da interação no terminal, sem atestado de presença física.

A fronteira experimental de inferência só conecta ao endpoint fixo do Ollama em loopback. A saída é texto, sem execução de ferramentas, caminhos de projetos ou ações originadas do modelo. O Ollama local permanece um processo confiável que o operador deve configurar para modelos locais. A aprovação local não cria concessão remota e a interrupção do transporte não atesta que o servidor interrompeu a inferência.

Geração remota aceita apenas texto para um modelo anunciado pelo Bridge. A identidade do dispositivo é conferida a cada chamada e o navegador precisa da sessão do proprietário. Aprovação depende do terminal local, e o backend guarda os eventos somente em RAM por prazo limitado. O provedor deve ser administrado pelo operador, e o aborto da conexão não comprova que a inferência terminou no provedor. Evite enviar dados sensíveis em ambientes de teste.

Na v6.5, locks e restrições do banco serializam operações de um mesmo dispositivo e limitam uma sessão ativa por proprietário e dispositivo (desde a migração 1067: uma por dispositivo e até quatro por proprietário). O histórico contém metadados, inclusive nomes de modelo, por sete dias. A recuperação pressupõe um backend por banco. A aplicação continua sem confirmação de parada do cálculo no provedor após fechar o transporte.

## Situação em 22/12/2026

- Servidor HTTP com prazos de cabeçalho (20 s), pedido (300 s) e ociosidade (65 s) e teto de cabeçalhos. Conexões simultâneas e taxa por rota são limites à parte.
- `/health/live` não consulta o banco; `/health` e `/health/ready` guardam o sucesso por 1 s. Nenhuma devolve detalhe do erro.
- Visitante recebe a mesma resposta 401 em rota protegida ou inexistente.
- O SQL das migrações publicadas tem hash conferido em teste.

## Auditoria crítica v7.2

| Prioridade e impacto | Evidência e arquivos | Correção ou próximo critério |
| --- | --- | --- |
| Alta. Envio de texto ao provedor antes de confirmar que o servidor ainda permite a execução. | Em `remote-agent.mjs`, monitor e gerador começavam em paralelo. Uma decisão local de tipo incorreto também podia passar por coerção. | Revalidação aguardada no limite de despacho e consentimento booleano estrito. Exercitar o contador do adaptador em `tests/agent-adapter.test.ts` e a auditoria persistente em `tests/workspace.test.ts`. |
| Alta. Cadastro e login nativos falhavam no Chromium, bloqueando o acesso ao Workspace. | O Chromium devolveu HTTP 403 no formulário de cadastro com a política anterior. Os testes Fetch enviavam Origin explicitamente. | Política `same-origin` e verificação exata de Origin no servidor. Executar `python3 tests/browser/auth_forms.py` após o build. |
| Alta antes de agentes com ferramentas. Revogação pode ocorrer depois da última leitura e antes ou durante a chamada local. | O cliente consulta o servidor periodicamente. O banco identifica a sessão, mas ainda falta identidade de tentativa no contrato de despacho. | Vincular concessão curta à tentativa, dispositivo, modelo e operação. Testar expiração, replay e perda de comunicação antes de liberar ferramentas. |
| Alta antes de réplicas. Ao abrir o banco, o processo interrompe trabalhos ativos. | `openDatabase` chama `interruptAgentJobs` sem identidade de instância. | Operar um único processo por banco. Exigir propriedade da execução e teste de recuperação concorrente antes de operar um pool com réplicas. |
| Alta antes de redes externas. A cobertura do cliente HTTPS do Feed depende de transporte controlado. | `feed-network.ts` e seus testes; as rotas só importam XML fornecido pelo usuário. | Testar o transporte TLS e a política de saída em rede autorizada antes de habilitar atualização de URLs. |

## Ameaça: terceiro com a senha apaga ou toma a conta

Cenário: amigo ou invasor que sabe a senha. Controles: exclusão só agendada por 7 dias, banner vermelho em todas as sessões, cancelamento só com a senha; 2FA TOTP opcional exigida no pedido, na desativação e na troca de senha (sem janela inicial); parear Bridge e conceder administrador pedem senha e 2FA; trocar a senha revoga computadores, aparelhos e convites de administrador; mudar 2FA ou passkeys encerra as outras sessões. Risco residual: uma 2FA ativada por terceiro só é desfeita com o segundo fator dele; recuperar depende do responsável pelo servidor.

## Situação conferida em 14/12/2026

Auditoria crítica v7.2: revalidação antes do despacho, 403 no Chromium e concessão vinculada à tentativa estão **corrigidos** (`remote-agent.mjs`, `tests/agent-adapter.test.ts`, `tests/browser/auth_forms.py`, migração 1005). **Abertos**: `interruptAgentJobs` sem identidade de instância (parcial; só um processo por banco), teste de TLS do Feed em rede autorizada (parcial), limite de login por IP atrás de proxy, ausência de MFA e recuperação de conta e retenção/criptografia em repouso. Fila em [HANDOFF](../HANDOFF.md#próximas-correções-auditoria-14122026).

## Ligar o celular ao computador (migração 1069)

- **Código interceptado ou adivinhado**: vale 5 minutos, uma vez, só para a mesma conta, com 5 tentativas; ainda exige o Permitir no navegador que o gerou, com número de conferência nas duas telas.
- **Celular perdido**: revogar encerra sessões, fluxos e tarefas. O vínculo não é uma credencial: quem tem a senha entra como navegador comum, sem a restrição. Por isso trocar a senha continua necessário.
- **Sessão restrita tentando se liberar**: senha, 2FA, passkeys, pareamento, papel de administrador e revogação emergencial são recusados no servidor para a sessão de celular ligado.
- **Pedido deixado vencer**: não libera a sessão; ela termina e é preciso entrar de novo.
- **Cookie do aparelho copiado**: não autentica; só restringe quem o apresentar junto de um login válido.
- **Rede local**: sem HTTPS, senha, sessão e textos podem ser lidos por quem está na mesma rede. Use só em rede própria; acesso externo depende da decisão D2.

## Chats de IA (migração 1067)

Só o dono do workspace lê os próprios chats; o ID de chat ou de tentativa de outra conta responde 404. Histórico desligado por padrão. Ligado, o texto (já mascarado, salvo envio explícito sem máscara) fica no banco sem cifra em repouso, como as demais mensagens: quem tem acesso ao banco ou aos backups lê. Desligar apaga na hora e impede gravação tardia da tentativa em curso; um backup antigo restaurado traz as linhas apagadas até vencerem.

## Recuperação de conta (migração 1079)

Ativos: chave de recuperação (equivale à conta) e código do responsável. Atores: quem tem só a senha (não consegue chave imediata; o pedido dele é avisado e cancelável), terceiro sem credencial (resposta uniforme, 140 bits, limites que não trancam o dono), engenharia social contra o responsável (identidade por canal já conhecido, espera, aviso) e operador mal-intencionado (já controla o banco; fora do modelo, mas a emissão pelo script fica na trilha). Detalhes em [RECUPERACAO_DE_CONTA](RECUPERACAO_DE_CONTA.md).
