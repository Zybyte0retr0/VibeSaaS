# Backup e restauração

Vale só para o banco local (PGlite em disco): o app de computador e o servidor sem PostgreSQL. Com PostgreSQL use `pg_dump` e `pg_restore`.

**A cópia automática fica no mesmo computador.** Ela protege contra atualização com problema, banco corrompido e engano. **Não** protege contra perda, roubo ou defeito do disco. Cópia externa cifrada ainda não existe.

## O que é guardado

- Pasta `backups` ao lado do banco (no Windows, `%APPDATA%\TalkByte\backups`), permissão 0700/0600. Cada backup é uma pasta com `data.tar.gz`, `manifest.json` (data, versão do esquema, tamanho, SHA-256) e as imagens do Feed (link físico; cópia se o disco não permitir).
- **Antes de cada atualização do banco** (migração pendente), com o banco ainda na versão antiga. Se a cópia falhar (disco cheio, permissão), o banco não é migrado e o app não abre: libere espaço e tente de novo.
- **Um por dia** com o TalkByte aberto, a partir de 10 s depois da abertura.
- `server-secret.key` **não** entra: fica ao lado do banco. Sem a chave original a verificação em duas etapas de um backup restaurado fica indisponível; guarde uma cópia dela em local separado e protegido.
- Retenção: vence em 35 dias; no máximo 40 cópias ou 5 GB; os 3 backups mais recentes ficam sempre; o de antes de uma atualização ou restauração não some antes de 7 dias. Imagem apagada no TalkByte é apagada também dos backups.
- Excluído há pouco continua dentro dos backups até eles vencerem. O registro de exclusões (`deletion-ledger.jsonl`, ao lado do banco; só tipo e identificador) é mantido sozinho e reaplicado na restauração.

Variáveis (só no servidor; o app instalado as ignora): `TALKBYTE_BACKUP_DIR` (caminho absoluto, fora da pasta do banco), `TALKBYTE_BACKUP=off` (desliga o automático, inclusive o de antes da migração), `TALKBYTE_DELETION_LEDGER_FILE`.

## Restaurar

No app: **Configurações > Backups deste computador > Restaurar** (confirmação em janela do aplicativo). Se o banco não abrir, o próprio aviso de erro oferece o backup íntegro mais recente.

No servidor, com ele **parado**:

```sh
node scripts/backup.mjs list
node scripts/backup.mjs create
node scripts/backup.mjs verify NOME
node scripts/backup.mjs restore NOME                              # só mostra o que faria
node scripts/backup.mjs restore NOME --confirm "RESTAURAR NOME"
```

O que a restauração faz, nesta ordem:

1. Confere o SHA-256 e abre o backup numa pasta à parte, com as migrações.
2. Grava o registro de exclusões do banco atual (se ele abrir) e reaplica no restaurado.
3. Avança as sequências de identificadores para além do maior já usado, para um número nunca voltar. Se o banco atual não abrir, avança com folga de 1.000.000.
4. Encerra sessões, dispositivos lembrados, celulares e computadores ligados, pareamentos, passkeys, inscrições de notificação, pedidos de recuperação e convites em aberto. Registra `backup.restore` na trilha.
5. Troca as pastas. O banco anterior **não é apagado**: vira `postgres.antes-...` (aparece na lista como "banco de antes de uma restauração") e segue a mesma retenção.
6. Se o restaurado não abrir, o anterior volta sozinho. Queda no meio de qualquer passo é terminada na próxima abertura (`postgres.restore.json`). Não apague esse arquivo nem as pastas `postgres.*` à mão.

## O que volta junto (leia antes de restaurar)

- Senha e verificação em duas etapas são as da data do backup.
- Quem foi **removido de um workspace ou comunidade, bloqueado ou rebaixado** depois dessa data volta a como estava. Revise os membros.
- O que foi escrito depois dessa data não aparece.
- A cópia externa do hash da trilha (`TALKBYTE_AUDIT_HEAD_FILE`), se usada, vai acusar o corte: é esperado; guarde o arquivo antigo e comece outro.

## Limites

- A pasta do PostgreSQL embutido muda de formato se uma versão futura do PGlite trocar a versão maior do PostgreSQL: backups antigos precisarão do app antigo.
- A cópia segura o banco por frações de segundo (cerca de 2 s num banco de 340 MB em máquina carregada) e usa memória do tamanho do banco.
