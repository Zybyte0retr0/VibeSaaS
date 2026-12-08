# Segurança

Use somente dados sintéticos no desenvolvimento. Mantenha credenciais, dumps, bancos locais e configurações privadas fora do Git. O setup atual dispensa segredos de serviço. Configure HTTPS e uma origem pública explícita antes de usar um proxy reverso.

Comunique problemas pelo canal privado de segurança do repositório, quando habilitado. Inclua o impacto e o arquivo ou fluxo afetado. Remova dados pessoais e credenciais de qualquer evidência.

As verificações iniciais são `npm audit --audit-level=high`, `bash scripts/security/gitleaks.sh dir` e os testes de autorização. O modo `git` analisa o histórico após o primeiro commit. Consulte o [modelo de ameaças](docs/THREAT_MODEL.md) e a [política de scanners](docs/SCANNERS.md).
