# Modelo inicial de ameaças

Os ativos desta fase são e-mails, hashes de senha, sessões, canais e mensagens. O navegador é uma origem não confiável. O servidor autentica e autoriza ações antes de acessar o PostgreSQL embarcado. O diretório de dados pertence ao ambiente que executa a aplicação.

| Ameaça | Controle implementado | Risco residual |
| --- | --- | --- |
| Acesso de outra conta a um canal | Consultas escopadas pelo workspace autenticado, teste HTTP de leitura e escrita | Revisar isolamento no banco antes de adicionar papéis e serviços |
| Comprometimento de senhas e sessões | scrypt com salt, identificadores aleatórios de sessão, hash da sessão no banco, expiração e logout revogável | Autenticação sem MFA ou recuperação. Use TLS fora do loopback |
| Força bruta | Limite por IP e validação de tamanho | Limite em memória e local ao processo. Atrás de proxy, o IP do proxy compartilha o limite |
| CSRF e XSS | Origem exata em POST, cookie SameSite e HttpOnly, saída escapada, CSP | Preservar os controles ao adicionar JavaScript, uploads e APIs |
| Segredos no Git | Exclusões preventivas e Gitleaks | Rotacionar credenciais expostas e tratar o histórico conforme a política do repositório |
| Exposição de dados locais | Diretório ignorado, sem conteúdo de mensagens nos logs | Criptografia em repouso, retenção, exclusão e backups ainda exigem definição |
| Execução remota | Nenhum endpoint de execução nesta fase | Qualquer adaptador futuro exige identidade do dispositivo, concessões explícitas, isolamento e revogação |

A implantação pública ainda exige avaliação de privacidade, limites de carga, verificação de conta e revisão da autenticação e do isolamento.

Na colaboração, o papel é avaliado no servidor e as consultas têm escopo de workspace. Apenas proprietários gerenciam convites, membros e dispositivos. Convites e códigos de pareamento são imprevisíveis, de uso único e persistidos somente por hash. A autorização de SSE é revalidada com a sessão e o canal em cada leitura. O Bridge guarda o token em arquivo privado e não executa solicitações remotas nesta fase. A remoção de um membro revoga o acesso subsequente ao canal. Mensagens já entregues ao cliente podem permanecer com o usuário que as recebeu.

Sessões de diagnóstico revalidam a identidade do dispositivo e a revisão esperada em cada transição. Há unicidade de sessão ativa por dispositivo e unicidade de sequência por sessão. As transições publicam eventos duráveis na mesma operação. O navegador precisa da sessão do proprietário para ler o stream. A revogação bloqueia decisões com a credencial antiga e fecha o stream com o estado revogado. O diagnóstico não recebe argumentos de execução. A confirmação no cliente oficial depende da interação no terminal, sem atestado de presença física.

A fronteira experimental de inferência só conecta ao endpoint fixo do Ollama em loopback. A saída é texto, sem execução de ferramentas, caminhos de projetos ou ações originadas do modelo. O Ollama local permanece um processo confiável que o operador deve configurar para modelos locais. A aprovação local não cria concessão remota e a interrupção do transporte não atesta que o servidor interrompeu a inferência.

Geração remota aceita apenas texto para um modelo anunciado pelo Bridge. A identidade do dispositivo é conferida a cada chamada e o navegador precisa da sessão do proprietário. Aprovação depende do terminal local, e o backend guarda os eventos somente em RAM por prazo limitado. O provedor deve ser administrado pelo operador, e o aborto da conexão não comprova que a inferência terminou no provedor. Evite enviar dados sensíveis em ambientes de teste.

Na v6.5, locks e restrições do banco serializam operações de um mesmo dispositivo e limitam uma sessão ativa por proprietário e dispositivo. O histórico contém metadados, inclusive nomes de modelo, por sete dias. A recuperação pressupõe um backend por banco. A aplicação continua sem confirmação de parada do cálculo no provedor após fechar o transporte.

## Auditoria crítica v7.2

| Prioridade e impacto | Evidência e arquivos | Correção ou próximo critério |
| --- | --- | --- |
| Alta. Envio de texto ao provedor antes de confirmar que o servidor ainda permite a execução. | Em `remote-agent.mjs`, monitor e gerador começavam em paralelo. Uma decisão local de tipo incorreto também podia passar por coerção. | Revalidação aguardada no limite de despacho e consentimento booleano estrito. Exercitar o contador do adaptador em `tests/agent-adapter.test.ts` e a auditoria persistente em `tests/workspace.test.ts`. |
| Alta. Cadastro e login nativos falhavam no Chromium, bloqueando o acesso ao Workspace. | O Chromium devolveu HTTP 403 no formulário de cadastro com a política anterior. Os testes Fetch enviavam Origin explicitamente. | Política `same-origin` e verificação exata de Origin no servidor. Executar `python3 tests/browser/auth_forms.py` após o build. |
| Alta antes de agentes com ferramentas. Revogação pode ocorrer depois da última leitura e antes ou durante a chamada local. | O cliente consulta o servidor periodicamente. O banco identifica a sessão, mas ainda falta identidade de tentativa no contrato de despacho. | Vincular concessão curta à tentativa, dispositivo, modelo e operação. Testar expiração, replay e perda de comunicação antes de liberar ferramentas. |
| Alta antes de réplicas. Ao abrir o banco, o processo interrompe trabalhos ativos. | `openDatabase` chama `interruptAgentJobs` sem identidade de instância. | Operar um único processo por banco. Exigir propriedade da execução e teste de recuperação concorrente antes de operar um pool com réplicas. |
| Alta antes de redes externas. A cobertura do cliente HTTPS do Feed depende de transporte controlado. | `feed-network.ts` e seus testes; as rotas só importam XML fornecido pelo usuário. | Testar o transporte TLS e a política de saída em rede autorizada antes de habilitar atualização de URLs. |

## Saída de rede do vínculo GitHub (Dashboard GitHub)

É a primeira chamada externa feita pelo servidor por conta própria (o leitor de Feed continua sem rota). Fica desligada sem `TALKBYTE_GITHUB_CLIENT_ID` (a opção nem aparece nas Configurações). Hosts permitidos, em lista fechada e só por HTTPS, sem redirecionamento, sem usuário/senha na URL, com limite de 5 s e 512 KiB por resposta:

| Host | Para quê | Por quê |
| --- | --- | --- |
| `github.com` | `POST /login/device/code` e `POST /login/oauth/access_token` | OAuth Device Flow: só `client_id` (sem segredo), escopo `read:user`, sem `repo`. É o host das telas de autorização do GitHub; o servidor só usa esses dois caminhos. |
| `api.github.com` | `/user`, `/graphql` (`contributionsCollection`), `/search/issues` (PRs abertos do usuário) e `/users/LOGIN/events/public` (PushEvent) | API oficial e gratuita, só leitura. Contribuições, PRs e commits são os públicos. |

Salvaguardas: o token fica cifrado com AES-256-GCM (chave aleatória de 32 bytes em `github-token.key`, modo 0600, ao lado dos dados do servidor, nunca no banco nem no Git; a conta é dado autenticado adicional, então o texto cifrado de uma conta não abre em outra); nunca vai a log nem à auditoria (`github_link_event` guarda só "link" e "unlink"); o painel é por conta e vem de cache em memória de 10 minutos; ao ver `x-ratelimit-remaining: 0` ou 403/429 com reset, as chamadas pausam e o painel mostra os dados guardados; links só para `github.com` e todo texto vindo do GitHub é escapado. O avatar não é carregado (a política de conteúdo só aceita imagens do próprio servidor), então o painel mostra iniciais. **Limite conhecido:** desvincular apaga o token do servidor, mas o GitHub só o revoga com o segredo do aplicativo, que o TalkByte não guarda; a pessoa remove a autorização em github.com/settings/applications (a tela avisa). Perder o arquivo de chave invalida os vínculos (pede novo vínculo). O desktop não liga o vínculo (não lê variáveis de ambiente por desenho).

