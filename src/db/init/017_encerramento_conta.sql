BEGIN;

ALTER TABLE usuario
  ADD COLUMN IF NOT EXISTS encerrado_em TIMESTAMPTZ;

ALTER TABLE usuario
  ALTER COLUMN senha_hash DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_usuario_encerrado_em
  ON usuario (encerrado_em)
  WHERE encerrado_em IS NOT NULL;

COMMIT;
