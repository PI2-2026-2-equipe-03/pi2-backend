#!/usr/bin/env bash
# B6-04: homologação de backup e restauração, 100% via Docker.
# Pré-requisito: stack no ar (docker compose up -d db). Uso: bash scripts/testar-backup-restore.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

RESTORE=repeteco-db-restore
EVID=docs/testes/evidencias/b6-04
mkdir -p "$EVID"
exec > >(tee "$EVID/execucao.log") 2>&1

cleanup() { docker rm -f "$RESTORE" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

passo() { echo; echo "== $* =="; }

passo "1. Backup"
bash scripts/backup.sh
FILE="$(ls -1t backups/backup-*.sql | head -n 1)"
head -n 5 "$FILE"
grep -q 'PostgreSQL database dump complete' "$FILE" && echo "OK: rodapé do pg_dump presente"
echo "Tabelas no dump: $(grep -c '^CREATE TABLE' "$FILE")"

passo "2. Ambiente limpo"
docker run -d --name "$RESTORE" \
  -e POSTGRES_USER=restore -e POSTGRES_PASSWORD=restore -e POSTGRES_DB=restore \
  postgres:16-alpine >/dev/null
for i in $(seq 1 60); do
  docker exec "$RESTORE" pg_isready -h 127.0.0.1 -U restore -d restore -q && break
  [[ $i -eq 60 ]] && { echo "FALHOU: container não ficou pronto"; exit 1; }
  sleep 1
done
echo "OK: container $RESTORE pronto e vazio"

passo "3. Restauração"
bash scripts/restore.sh "$FILE" "$RESTORE" restore restore

passo "4. Comparação origem x restaurado"
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At' < scripts/contagem.sql > "$EVID/origem.txt"
docker exec -i "$RESTORE" psql -U restore -d restore -At < scripts/contagem.sql > "$EVID/restaurado.txt"
if diff "$EVID/origem.txt" "$EVID/restaurado.txt"; then
  echo "OK: origem e restaurado IDENTICOS ($(wc -l < "$EVID/origem.txt") itens comparados)"
else
  echo "FALHOU: diferenças entre origem e restaurado"; exit 1
fi

passo "5. Teste negativo: banco de destino não vazio"
if bash scripts/restore.sh "$FILE" "$RESTORE" restore restore; then
  echo "FALHOU: restore aceito em banco não vazio"; exit 1
else
  echo "OK: restore recusado"
fi

passo "6. Teste negativo: backup vazio"
EMPTY="$(mktemp)"
if bash scripts/restore.sh "$EMPTY" "$RESTORE" restore restore; then
  rm -f "$EMPTY"; echo "FALHOU: arquivo vazio aceito"; exit 1
else
  rm -f "$EMPTY"; echo "OK: arquivo vazio recusado"
fi

passo "RESULTADO: HOMOLOGADO"
echo "Arquivo testado: $FILE ($(wc -c < "$FILE") bytes)"