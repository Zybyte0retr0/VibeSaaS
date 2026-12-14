# Critérios de produção

O TalkByte está em revisão de incrementos. Os testes automatizados demonstram os fluxos indicados no [plano de integração](PR_INTEGRATION_PLAN.md). A implantação comercial exige validação operacional e aprovação próprias.

| Área | Evidência atual | Condição para produção |
| --- | --- | --- |
| Banco | PGlite reabre banco e preserva dados e auditoria. O SQL de esquema, restrições e restore foi verificado em PostgreSQL 17.6 descartável. | Validar adaptador e pool da aplicação com PostgreSQL, migrações concorrentes e operação de backup e restauração com carga representativa. |
| Processos | A recuperação de geração opera com um backend por banco e finaliza execuções interrompidas. | Definir topologia, dono da execução, lease se houver múltiplos processos e ensaios de interrupção. |
| Identidade | Isolamento por conta, workspace, dispositivo e sessão exercitado em integração. | Revisar autenticação, recuperação de conta, retenção de sessões e controles multi-tenant em todas as rotas aplicáveis. |
| Sessões de IA | Aprovação local, eventos ordenados e revogação exercitados com transporte controlado. | Validar inferência autorizada e distinguir o aborto de transporte da parada de processamento pelo provedor. |
| Bridge | Cliente Node.js testado em Linux. Sem listener público no dispositivo. | Verificar instaladores e proteção das credenciais em cada sistema anunciado, rota privada autenticada e atualização segura. |
| Feed | RSS e Atom manuais e exportação privada. O PR #11 passa nos testes da política HTTPS com transporte controlado. | Verificar autorização, rede de saída e TLS em staging antes de habilitar downloads nas rotas. A integração com X exige condições oficiais e validação de escopo e custos. |
| Dados | Auditoria de geração por sete dias. Prompt e resposta em RAM. | Definir retenção de cada categoria, exclusão, exportação, backups, resposta a incidentes e avaliação jurídica aplicável. |
| Operação | Endpoint de saúde, CI e testes de integração. | Staging autorizado, métricas, alertas, testes de carga e procedimento operacional. |
| Produto | Canais, colaboração e Feed disponíveis nas branches de revisão. | Critérios de acessibilidade, responsividade e jornadas de operação aprovados em plataformas suportadas. |
| Segurança | Gitleaks, Semgrep e npm audit executados. | Revisão de ameaças, testes e scanners adicionais quando aplicáveis. O HTTP 403 do OSV deixou incompleta a consulta de advisories. |

Em desenvolvimento, use dados sintéticos e solução única de backend por banco. Os comandos básicos e a configuração estão no [README](../README.md). A autorização para publicar código no GitHub privado não cobre implantação pública, uso de contas pessoais ou contratação de serviços.
