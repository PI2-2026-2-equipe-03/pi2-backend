# B6-03 — Validação da reconstrução do banco de dados do zero

Depende de: B6-01 (refatoração do modelo) e B6-02.

## Como a reconstrução funciona

O volume `tagravado_db_data` guarda o PGDATA. O entrypoint do Postgres só executa `/docker-entrypoint-initdb.d/docker-init.sh` quando o volume está vazio. O script aplica, em ordem alfabética e com `ON_ERROR_STOP=1`:

1. `/migrations/*.sql` (`src/db/init/001` a `016`)
2. `/seed/*.sql` (só em dev, `src/db/seed/seed.sql`)

Depois, o serviço `seed` (só em dev, `docker-compose.override.yml`) roda `src/scripts/seed.ts`, que cria os usuários de demonstração via tabela `"user"` (a trigger `trg_vincular_novo_usuario_auth` cria `usuario` e `usuario_auth`), arenas, quadras, câmeras, patrocinadores e replays. Ele só sobe depois que o `db` fica `healthy`. O healthcheck usa `-h 127.0.0.1`, então só passa quando o servidor definitivo está no ar, depois do init.

## Procedimento

Ambiente: desenvolvimento (com o override). Executar na raiz do repositório. As variáveis do `.env` não existem no shell do host: nos comandos com `psql`, elas são lidas dentro do container (`sh -c '...'`). Se a porta do backend não for 3000, ajustar nos `curl`.

### 1. Estado inicial

```bash
docker compose ps
docker volume ls | grep pi2-backend_tagravado_db_data
bash scripts/backup.sh   # opcional, se houver dados a preservar
```

### 2. Remover o volume

```bash
docker compose down -v
docker volume ls | grep pi2-backend_tagravado_db_data   # não deve retornar nada
```

### 3. Subir do zero

```bash
docker compose up -d --build
docker compose logs db | grep -E "docker-init|ERROR"
docker compose ps   # db healthy
docker compose logs seed
```

Esperado:

- 16 linhas `docker-init: aplicando /migrations/0NN_*.sql` (001 a 016) e 1 linha para `/seed/seed.sql`.
- Nenhuma linha `ERROR`.
- Log do `seed` terminando em `Seed concluído: 5 usuários, 6 arenas, 18 quadras, N replays disponíveis`. N varia porque os replays do dia só são gerados para horários já passados.

### 4. Validar o banco

Abrir o psql:

```bash
docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

Tabelas criadas (esperado: 26):

```sql
SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';
```

Volumes de dados (esperado após `seed.sql` + `seed.ts`):

```sql
SELECT 'usuario' t, count(*) FROM usuario UNION ALL      -- 25
SELECT 'gestor_arena', count(*) FROM gestor_arena UNION ALL  -- 12
SELECT 'administrador', count(*) FROM administrador UNION ALL -- 11
SELECT 'arena', count(*) FROM arena UNION ALL             -- 17
SELECT 'quadra', count(*) FROM quadra UNION ALL           -- 29
SELECT 'camera', count(*) FROM camera UNION ALL           -- 34
SELECT 'patrocinador', count(*) FROM patrocinador UNION ALL -- 16
SELECT 'perfil', count(*) FROM perfil;                    -- 3
```

Perfis sincronizados pelas triggers (esperado: ADM 11, CLI 12, USR 2):

```sql
SELECT p.codigo, count(*) FROM usuario u JOIN perfil p ON p.id_perfil = u.id_perfil GROUP BY 1 ORDER BY 1;
```

Identidades sem vínculo (esperado: 0 linhas). Os 20 usuários de `seed.sql` não têm `usuario_auth` por desenho (não fazem login); a checagem é no sentido contrário:

```sql
SELECT u.id, u.email FROM "user" u LEFT JOIN usuario_auth ua ON ua.id_auth = u.id WHERE ua.id_auth IS NULL;
```

Códigos de arena gerados pelo DEFAULT (esperado: 0):

```sql
SELECT count(*) FROM arena WHERE codigo_arena !~ '^ARENA-[2-9A-HJ-NP-Z]{4}$';
```

Testes de integridade (esperado: 17 linhas `OK`, nenhuma `FALHOU`; o script termina com ROLLBACK):

```bash
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < src/db/tests/integridade.sql 2>&1 | grep -E "OK|FALHOU"
```

### 5. Smoke test da API

```bash
curl -s http://localhost:3000/api/health
curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"adm@tagravado.test","password":"<senha do seed.ts>"}'
```

Esperado: `status: ok` e login com `user.role = ADMIN`.

### 6. Repetibilidade

```bash
docker compose down            # sem -v
docker compose up -d
docker compose logs db | grep docker-init   # não deve reexecutar migrações
docker compose run --rm seed   # idempotente: conclui sem erro
```

## Pontos de atenção

1. Falha no meio do init: o PGDATA fica parcialmente inicializado e, no próximo `up`, o init não roda de novo (volume não vazio). Banco meio migrado. Sempre refazer `docker compose down -v` antes de nova tentativa.
2. Problema encontrado e corrigido: o serviço `seed` do `docker-compose.override.yml` não declarava `networks`. Como o `db` está só em `pi2-net`, o seed caía na rede `default` e falhava com `getaddrinfo EAI_AGAIN db`. Correção: adicionar ao serviço `seed`:

```yaml
    networks:
      - pi2-net
```

3. O nome real do volume é prefixado pelo projeto: `pi2-backend_tagravado_db_data`. Se a remoção não ocorrer, verificar containers que ainda o usam com `docker ps -a --filter volume=pi2-backend_tagravado_db_data`.
4. `massa.sql` e `explain.sql` não fazem parte da reconstrução (carga de 20 mil arenas, só para teste de índices).

## Evidências
 
Execução em 06/12/2026, ambiente de desenvolvimento (Postgres 16).
 
| Critério | Resultado | Evidência |
|---|---|---|
| Volume removido (`down -v` + `volume ls` vazio) | OK | [print](testes/evidencias/b6-03/01-volume-removido.png) |
| Migrações 001–016 e seed.sql aplicadas automaticamente, sem ERROR | OK (16 migrações + seed.sql) | [print](testes/evidencias/b6-03/02-up-migracoes-seed.png) |
| Seed (`seed.ts`) concluído automaticamente | OK (5 usuários, 6 arenas, 18 quadras, 217 replays) | [print](testes/evidencias/b6-03/02-up-migracoes-seed.png) |
| 26 tabelas, contagens e perfis conforme esperado | OK | [print](testes/evidencias/b6-03/03-validacao-banco.png) |
| Integridade: 17 OK, 0 FALHOU; 0 identidades órfãs | OK | [integridade](testes/evidencias/b6-03/04-integridade-api.png), [órfãs](testes/evidencias/b6-03/03-validacao-banco.png) |
| API: health e login ok | OK (login com role ADMIN) | [print](testes/evidencias/b6-03/04-integridade-api.png) |
| Repetibilidade: init não reexecuta, seed idempotente | OK (217 replays na repetição) | [print](testes/evidencias/b6-03/05-repetibilidade.png) |
 
### 1. Volume removido
 
![Volume removido](evidencias/01-volume-removido.png)
 
### 2. Subida do zero: migrações e seed automáticos
 
![Migrações e seed](evidencias/02-up-migracoes-seed.png)
 
### 3. Validação das tabelas, contagens e perfis
 
![Validação do banco](evidencias/03-validacao-banco.png)
 
### 4. Testes de integridade e API
 
![Integridade e API](evidencias/04-integridade-api.png)
 
### 5. Repetibilidade
 
![Repetibilidade](evidencias/05-repetibilidade.png)
 