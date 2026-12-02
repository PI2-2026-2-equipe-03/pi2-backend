BEGIN;

DROP TABLE IF EXISTS auditoria_exclusao_replay;

ALTER TABLE usuario
  DROP COLUMN IF EXISTS tentativas_login,
  DROP COLUMN IF EXISTS bloqueado_ate;
ALTER TABLE "user"
  DROP COLUMN IF EXISTS tentativas_login,
  DROP COLUMN IF EXISTS bloqueado_ate;

ALTER TABLE usuario DROP CONSTRAINT IF EXISTS usuario_email_key;
ALTER TABLE patrocinador DROP CONSTRAINT IF EXISTS patrocinador_id_gestor_nome_key;

CREATE INDEX IF NOT EXISTS idx_arena_nome ON arena (nome);

COMMIT;