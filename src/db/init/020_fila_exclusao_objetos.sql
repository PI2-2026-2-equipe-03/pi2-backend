BEGIN;

-- Fila de exclusão de objetos do bucket que não pertencem a replays (frames de referência).
-- Chaveada pela chave do objeto, e não por id: uma chave reaproveitada (o frame do agente de
-- uma câmera recriada com o mesmo id) volta para a fila via ON CONFLICT no enfileiramento.
CREATE TABLE IF NOT EXISTS object_deletion_job (
  chave_objeto         VARCHAR(500) PRIMARY KEY,
  motivo               VARCHAR(40)  NOT NULL,  -- 'camera_excluida' | 'frame_manual_substituido'
  criado_em            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  tentativas           SMALLINT     NOT NULL DEFAULT 0,
  proxima_tentativa_em TIMESTAMPTZ  NULL,
  ultimo_erro          TEXT         NULL,
  concluido_em         TIMESTAMPTZ  NULL
);

-- Só os pendentes interessam ao processamento agendado.
CREATE INDEX IF NOT EXISTS object_deletion_job_pendentes
  ON object_deletion_job (criado_em) WHERE concluido_em IS NULL;

COMMIT;
