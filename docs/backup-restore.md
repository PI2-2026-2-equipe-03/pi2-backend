# Protocolo de Backup e Restauração do Banco de Dados

**Issue:** B6-04 — Homologação do Protocolo de Backup e Restauração
**Banco:** PostgreSQL 16 (container `db` do docker-compose)
**Scripts:** `scripts/backup.sh`, `scripts/restore.sh`, `scripts/contagem.sql`

## 1. Escopo

Cobre o banco PostgreSQL (schema completo, dados, índices, constraints, triggers e funções, incluindo as tabelas do Better Auth). Não cobre os vídeos e imagens no Cloudflare R2 (ver seção 7).

## 2. Backup

Comando (a partir da raiz do projeto, com a stack no ar):

```bash
bash scripts/backup.sh
```

O script executa `pg_dump --format=plain --no-owner --no-privileges` dentro do container `db`, grava em arquivo temporário e só o move para `backups/backup-<UTC>-<pid>.sql` se não estiver vazio. O diretório `backups/` é ignorado pelo git e o arquivo é criado com `umask 077`.

Validação do arquivo gerado:

```bash
ls -l backups/
head -n 20 backups/backup-*.sql          # cabeçalho do pg_dump
grep -c '^CREATE TABLE' backups/backup-*.sql
tail -n 3 backups/backup-*.sql           # deve terminar com "PostgreSQL database dump complete"
```

## 3. Restauração em ambiente limpo

Nunca restaurar sobre o banco em uso. Usar um container separado e vazio:

```bash
docker run -d --name repeteco-db-restore \
  -e POSTGRES_USER=restore -e POSTGRES_PASSWORD=restore -e POSTGRES_DB=restore \
  postgres:16-alpine

until docker exec repeteco-db-restore pg_isready -h 127.0.0.1 -U restore -d restore; do sleep 1; done

bash scripts/restore.sh backups/<arquivo>.sql repeteco-db-restore restore restore
```

O `restore.sh` aborta se o arquivo estiver vazio, se o container for o de produção/dev ou se o banco de destino não estiver vazio, e aplica o dump com `ON_ERROR_STOP=1` e `--single-transaction` (tudo ou nada).

Limpeza após a validação:

```bash
docker rm -f repeteco-db-restore
```

## 4. Validação da integridade

Compara contagem de linhas por tabela, índices, constraints e triggers entre origem e restauração:

```bash
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At' < scripts/contagem.sql > origem.txt
docker exec -i repeteco-db-restore psql -U restore -d restore -At < scripts/contagem.sql > restaurado.txt
diff origem.txt restaurado.txt && echo "IDENTICO"
```

Critério de aprovação: `diff` sem saída (`IDENTICO`). Opcionalmente, conferir uma consulta de negócio nos dois bancos, por exemplo:

```sql
SELECT count(*) FROM replay WHERE status = 'disponivel';
```

### 4.1 Execução automatizada (tudo via Docker)

Roda backup, restauração em container limpo, comparação e os dois testes negativos, e grava o log e os arquivos de comparação em `docs/testes/evidencias/b6-04/`:

```bash
docker compose up -d db
bash scripts/testar-backup-restore.sh
```

Para resultado determinístico, parar o backend durante o teste (`docker compose stop backend`), pois sessões e rate limit gravam no banco.

## 5. Rotina recomendada

- Backup diário (cron do host): `0 3 * * * cd /caminho/projeto && bash scripts/backup.sh`
- Reter os últimos 7 backups: `ls -1t backups/backup-*.sql | tail -n +8 | xargs -r rm --`
- Copiar o arquivo para fora do servidor (outro disco ou bucket) após cada backup.
- Repetir o teste de restauração (seção 3 e 4) a cada mudança de schema relevante.

## 6. Limitações

- O dump contém apenas o banco. Os vídeos (`arquivo_url` guarda a chave do objeto) ficam no R2 e não são restaurados por este processo; como expiram em 7 dias, replays restaurados cujo objeto já foi removido ficarão sem arquivo.
- Formato `plain` restaura apenas por `psql`, sem restauração seletiva de tabelas.
- O dump contém dados pessoais e hashes de senha: não versionar nem compartilhar sem proteção.