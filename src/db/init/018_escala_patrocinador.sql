BEGIN;

-- Escala de exibição da logo no replay (issue #96): fração do tamanho máximo que o agente
-- reserva para a logo, mantendo a proporção natural da imagem. 1.00 mantém o tamanho atual.
ALTER TABLE patrocinador
  ADD COLUMN IF NOT EXISTS escala NUMERIC(3, 2) NOT NULL DEFAULT 1.00;

ALTER TABLE patrocinador
  DROP CONSTRAINT IF EXISTS patrocinador_escala_check;

ALTER TABLE patrocinador
  ADD CONSTRAINT patrocinador_escala_check CHECK (escala > 0 AND escala <= 1);

COMMIT;
