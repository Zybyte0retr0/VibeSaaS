# Minuta · Política de segurança da informação, correção por gravidade e responsabilidades

Status: **PENDENTE_DE_VALIDACAO** (dono da CEZBYTE e jurídico). Descreve o que o repositório já faz e propõe prazos de correção; os prazos só valem depois que o dono os aprovar. Não é parecer jurídico nem certificação. Itens LGPD: 016, 152, 183, 186, 187.

## 1. Escopo e princípios

Vale para o código, os dados de contas e as cópias de segurança do TalkByte. Princípios: mínimo privilégio, autorização sempre no servidor, nenhum conteúdo de mensagem, prompt, senha ou token em logs ou na trilha, dados sintéticos em desenvolvimento, nada de segredo no Git e nenhum custo novo sem aprovação do dono.

## 2. Controles em vigor (verificáveis no repositório)

| Controle | Onde |
|---|---|
| Autenticação com scrypt, sessão rotacionada, 2FA e passkeys opcionais | `apps/web/src/auth.ts`, `two-factor.ts`, `passkeys.ts` |
| Cabeçalhos, CSP sem inline, Referrer-Policy, no-store | `apps/web/src/security-headers.ts`, `tests/security-headers.test.ts` |
| Trilha de auditoria sem conteúdo, com cadeia de hashes | `apps/web/src/audit.ts`, `audit-chain.ts` |
| Segredos: gitleaks nos modos arquivos e git; guarda de arquivos privados | `scripts/security/` |
| Dependências: `npm audit`, SBOM CycloneDX e Dependabot | `scripts/security/sbom.mjs`, `.github/dependabot.yml`, `.github/workflows/quality.yml` |
| SAST: Semgrep 1.188.0 com regras próprias | `security/scanners/semgrep.yml` |
| Detecção de segredos antes de enviar texto a um agente | `apps/web/src/secret-scan.ts` |

## 3. Correção de vulnerabilidades por gravidade (proposta)

Gravidade segue CVSS v3.1 do aviso (`npm audit`, GitHub Advisory) ou a avaliação do mantenedor quando não houver nota. O prazo conta a partir da confirmação de que o TalkByte é afetado.

| Gravidade | Prazo para corrigir ou mitigar | Ação imediata |
|---|---|---|
| Crítica (9,0 a 10,0) | 48 horas | Mitigar já (desligar a rota ou o recurso), avisar o dono, abrir registro de incidente se houver exposição de dados |
| Alta (7,0 a 8,9) | 7 dias | Corrigir em PR dedicado com teste de regressão |
| Média (4,0 a 6,9) | 30 dias | Agrupar com a próxima atualização |
| Baixa (0,1 a 3,9) | 90 dias | Registrar e tratar na revisão periódica |

O CI já reprova PR com vulnerabilidade alta ou crítica em dependência (`npm audit --audit-level=high`). Exceções (sem correção publicada) exigem nota em `docs/SECURITY_AUDIT.md` com mitigação e data de reavaliação. Nenhum release é publicado com crítica ou alta conhecida e não mitigada.

## 4. Divulgação responsável

Quem encontrar uma falha deve relatar em privado (consulte `SECURITY.md`), sem acessar dados de terceiros, sem teste de negação de serviço e sem divulgar antes da correção ou de 90 dias, o que vier primeiro. O mantenedor confirma o recebimento em 5 dias úteis e informa o prazo previsto conforme a tabela acima. O contato oficial (e-mail ou formulário de segurança) é **PENDENTE_DE_VALIDACAO**: depende do dono.

## 5. Responsabilidades

| Papel | Responsabilidade |
|---|---|
| Dono da CEZBYTE | Aprova esta política e os prazos, designa o encarregado e o responsável de segurança, decide comunicações a ANPD e titulares com o jurídico |
| Engenharia | Corrige vulnerabilidades nos prazos, mantém testes, SBOM e varreduras, não lê conteúdo de usuários |
| Responsável de privacidade (`TALKBYTE_PRIVACY_OFFICERS`) | Atende a fila de titulares em 15 dias, exige 2FA, não vê conteúdo de mensagens |
| Dono do workspace | Controlador dos dados do workspace: papéis, convites, retenção, pedidos do workspace |
| Suporte | Sem acesso a conteúdo; encaminha pedidos de titulares ao canal de privacidade |

Treinamento e acordos de confidencialidade (LGPD-184) ficam fora do repositório. Revisões de segurança e privacidade acontecem a cada release com auditoria registrada em `docs/SECURITY_AUDIT.md` e, no mínimo, a cada 6 meses (calendário a aprovar pelo dono).
