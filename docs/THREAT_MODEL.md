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
