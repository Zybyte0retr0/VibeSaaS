# Verificações de segurança

| Ferramenta | Escopo | Situação |
| --- | --- | --- |
| Gitleaks | Segredos em arquivos candidatos a commit e histórico | Configurado e executado nos arquivos locais. Histórico será verificado pela CI após o primeiro commit |
| Semgrep | Regras locais para execução dinâmica e SQL interpolado | Configurado na CI. Duas regras verificadas localmente |
| Trivy | Imagens e sistema de arquivos | Previsto para quando houver imagem publicável |
| OWASP ZAP | Validação defensiva da aplicação em staging | Previsto para uma instância de staging com TLS e autorização explícita |
| OSV Scanner | Dependências resolvidas no lockfile | Aplicável ao lockfile npm. Pendente de execução. A checagem inicial usa npm audit |
| Checkov | Infraestrutura como código | Previsto quando houver recursos gerenciados como código |
| OWASP Dependency-Check | Análise adicional de composição | Reavaliar ao adicionar ecossistemas com cobertura relevante |
