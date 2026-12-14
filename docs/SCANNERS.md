# Verificações de segurança

| Ferramenta | Escopo | Situação |
| --- | --- | --- |
| Gitleaks | Segredos em arquivos candidatos a commit e histórico | Configurado e executado nos arquivos locais. Histórico será verificado pela CI após o primeiro commit |
| Semgrep | Regras locais para execução dinâmica e SQL interpolado | Configurado na CI. Quatro regras verificadas localmente |
| Trivy | Imagens e sistema de arquivos | Previsto para quando houver imagem publicável |
| OWASP ZAP | Validação defensiva da aplicação em staging | Previsto para uma instância de staging com TLS e autorização explícita |
| OSV Scanner | Dependências resolvidas no lockfile | Aplicável ao lockfile npm. Executado com v2.7.1. Identificou 99 pacotes e recebeu 403 da API OSV. A auditoria npm funcionou |
| Checkov | Infraestrutura como código | Previsto quando houver recursos gerenciados como código |
| OWASP Dependency-Check | Análise adicional de composição | Reavaliar ao adicionar ecossistemas com cobertura relevante |

Na v6.2, a tentativa de usar o arquivo oficial de advisories npm do OSV em armazenamento público também recebeu HTTP 403 do proxy. O npm audit continua disponível e é verificado na CI.

A consulta OSV e a alternativa oficial de download do banco npm foram bloqueadas pelo proxy. Gitleaks, Semgrep e npm audit permanecem as verificações aplicadas no ambiente atual.

A v6.5 mantém Gitleaks, Semgrep e auditoria npm na CI. Trivy de imagem, ZAP, Checkov e OWASP Dependency-Check permanecem nas condições de aplicabilidade da tabela.

## Proteção de arquivos preparados

A CI executa `python3 -B scripts/security/private_file_guard.py` sobre o índice Git antes de instalar dependências. A regra vale também para exemplos de arquivos dotenv. O verificador compara nomes de caminhos sem distinguir maiúsculas de minúsculas, bloqueia diretórios de estado local, credenciais em formatos conhecidos, bancos, backups, logs e o ZIP do Private Setup. Código de instalação e documentação sanitizada são permitidos.

O verificador reconhece ZIPs pela extensão ou assinatura inicial, lê apenas metadados e compara os nomes do diretório central e dos registros locais. Ele recusa caminhos inseguros, entradas criptografadas, links simbólicos, arquivos aninhados identificados pelo nome e formatos de arquivo compactado que não pode inspecionar. Os limites são 16 MiB de arquivo, 2 MiB de diretório central, 128 MiB de tamanho expandido declarado e 4096 entradas. As mensagens de CI mostram somente categorias e contagens.

Para verificar um ZIP de distribuição antes do envio, execute `python3 -B scripts/security/private_file_guard.py --archive /caminho/pacote.zip`. O guard verifica caminhos e estrutura. Gitleaks e a revisão dos arquivos de origem continuam necessários para identificar segredos no conteúdo. A análise do índice cobre a árvore preparada, enquanto Gitleaks continua verificando o histórico no workflow. Execute os testes com `python3 -B -m unittest discover -s tests/security`.
