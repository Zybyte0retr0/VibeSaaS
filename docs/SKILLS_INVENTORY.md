# Inventário de skills

Commits consultados durante a implantação inicial. A revisão v6.1 está registrada abaixo.

| Repositório | HEAD observado | Uso a avaliar |
| --- | --- | --- |
| openai/skills | `49f948faa9258a0c61caceaf225e179651397431` | Engenharia e testes no Codex |
| goul4rt/lgpd-skills | `a6ba081a5d99e2dfb52ab6a25f199eb31846140b` | Inventário, retenção e direitos |
| better-auth/skills | `20c9e88a5c007461a703f1c213572b073196113e` | Autenticação e recuperação de conta |
| supabase/agent-skills | `c9be0e931b7930f7d02126d04774d904c381e7d7` | PostgreSQL e políticas de isolamento |
| trailofbits/skills | `149d7b21f4067765b82e67029730b42d228ef4b4` | Revisão defensiva e modelagem de ameaças |
| microsoft/postgres-skills | `eb191ef09bc0a71c64a3916e5ac9f094021e1c7e` | Transações, índices e diagnóstico |
| mukul975/privacy-data-protection-skills | `9b2ef9eae161c00a17241d42a388571321b33e9f` | Minimização e retenção |
| howardhsieh/agent-security-skills | `12dd0d9ef701677aacaf0ac5f52f3815c263b89d` | Revisão de permissões e dependências |

## Revisão v6.1

Os oito repositórios foram inspecionados no commit registrado. A triagem de README, manifestos e diretórios de hooks indica os seguintes pontos:

| Origem | Licença observada e situação |
| --- | --- |
| OpenAI | Licenças por skill. Seleção futura conforme ferramenta e permissão |
| LGPD Skills | MIT. Mapeamento consultado na revisão do inventário. Script auxiliar voltado a Prisma não executado |
| Better Auth | Nenhum arquivo de licença localizado na raiz. Instalação pendente de licença e adoção do framework |
| Supabase | MIT. A skill PostgreSQL 1.1.1 contém apenas Markdown, sem scripts ou hooks. Instalada em `.agents/skills` e referências verificadas |
| Trail of Bits | CC BY-SA 4.0 na raiz. Hooks de outras skills exigem análise individual antes de ativação |
| Microsoft | MIT. Guia de PostgreSQL combina orientações genéricas e Azure. Revisão de scripts de migração e adoção pendentes |
| Privacy Data Protection | Apache 2.0. Coleção inclui scripts Python. Pendente seleção e auditoria por domínio |
| Agent Security | Apache 2.0. Plugin inclui hooks e scripts. Instalação pendente de revisão das permissões |

Reinstale a skill documental com `bash scripts/setup/install-postgres-skill.sh`. O script baixa o commit fixado, valida a estrutura e instala apenas o diretório revisado. A descoberta pelo agente em uma nova sessão ainda precisa ser confirmada.

Na v6.2, a skill documental Supabase PostgreSQL permanece instalada localmente no commit fixado anterior, sem hooks ou scripts ativos. As demais coleções seguem em avaliação.

A v6.3 preserva a instalação documental Supabase PostgreSQL. Nenhuma nova coleção foi habilitada.

A v6.5 manteve a skill documental PostgreSQL já auditada. Nenhuma nova coleção foi instalada.
