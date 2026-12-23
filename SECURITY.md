# Segurança

Use somente dados sintéticos no desenvolvimento. Mantenha credenciais, dumps, bancos locais e configurações privadas fora do Git. O setup atual dispensa segredos de serviço. Configure HTTPS e uma origem pública explícita antes de usar um proxy reverso.

As verificações iniciais são `npm audit --audit-level=high`, `bash scripts/security/gitleaks.sh dir` e os testes de autorização. O modo `git` analisa o histórico após o primeiro commit. Consulte o [modelo de ameaças](docs/THREAT_MODEL.md) e a [política de scanners](docs/SCANNERS.md).

## Versões suportadas

| Versão | Recebe correção de segurança |
| --- | --- |
| `main` | Sim |
| Prévia mais recente (`0.1.0-preview.N`) | Só pela próxima prévia; não há correção aplicada em instalador já gerado |
| Prévias anteriores | Não |

## Como relatar uma vulnerabilidade

**Ainda não há canal privado publicado.** O relato privado de vulnerabilidades do GitHub está desligado neste repositório e nenhum endereço de contato foi definido (PENDENTE_DE_VALIDACAO). Até lá, não descreva a falha em issue, pull request ou discussão pública: abra uma issue pedindo um canal privado, sem nenhum detalhe técnico, e aguarde a resposta do mantenedor.

Ao relatar pelo canal combinado, informe o impacto e o arquivo ou fluxo afetado e remova dados pessoais e credenciais das evidências.

## Divulgação responsável e prazos

Não acesse dados de terceiros, não provoque indisponibilidade e não divulgue antes da correção. O mantenedor confirma o recebimento em 5 dias úteis. Prazos de correção por gravidade (crítica 48 horas, alta 7 dias, média 30, baixa 90) estão na [minuta da política de segurança](compliance/security/POLITICA_SI.md), pendente de aprovação do dono. O SBOM sai com `node scripts/security/sbom.mjs`.
