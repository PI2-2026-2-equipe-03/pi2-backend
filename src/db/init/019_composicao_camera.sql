BEGIN;

-- Composição do replay por câmera (issue #99). Sem linha em camera_composicao = a câmera herda
-- o padrão do config.json do agente. A versão serve à trava otimista entre admins e à
-- confirmação do agente (versao_aplicada).
CREATE TABLE IF NOT EXISTS camera_composicao (
  id_camera       UUID PRIMARY KEY REFERENCES camera(id_camera) ON DELETE CASCADE,
  proporcao       VARCHAR(5) NOT NULL CHECK (proporcao IN ('9:16', '4:5', '1:1', '4:3', '16:9')),
  recorte_x       NUMERIC(4, 3) NOT NULL DEFAULT 0.5 CHECK (recorte_x BETWEEN 0 AND 1),
  recorte_y       NUMERIC(4, 3) NOT NULL DEFAULT 0.5 CHECK (recorte_y BETWEEN 0 AND 1),
  recorte_zoom    NUMERIC(3, 2) NOT NULL DEFAULT 1 CHECK (recorte_zoom BETWEEN 1 AND 3),
  posicao_video   VARCHAR(10) NOT NULL DEFAULT 'centro' CHECK (posicao_video IN ('centro', 'alto')),
  arte_fundo      VARCHAR(30) NOT NULL DEFAULT 'ondas' CHECK (arte_fundo IN ('ondas', 'quadra', 'padrao', 'liso')),
  versao          INTEGER NOT NULL DEFAULT 1 CHECK (versao >= 1),
  atualizado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_por  UUID NULL REFERENCES usuario(id_usuario) ON DELETE SET NULL,
  versao_aplicada INTEGER NULL,
  aplicada_em     TIMESTAMPTZ NULL
);

-- Frame de referência da câmera: um por câmera, sempre o mais recente (agente ou upload manual).
CREATE TABLE IF NOT EXISTS camera_frame (
  id_camera    UUID PRIMARY KEY REFERENCES camera(id_camera) ON DELETE CASCADE,
  chave_objeto VARCHAR(500) NULL,
  url_externa  VARCHAR(500) NULL,
  origem       VARCHAR(10) NOT NULL CHECK (origem IN ('agente', 'manual')),
  largura      SMALLINT NOT NULL CHECK (largura > 0),
  altura       SMALLINT NOT NULL CHECK (altura > 0),
  capturado_em TIMESTAMPTZ NOT NULL,
  CHECK (chave_objeto IS NOT NULL OR url_externa IS NOT NULL)
);

-- Duração real do replay: o agente informa os segundos efetivamente gravados (teto = buffer padrão).
ALTER TABLE replay DROP CONSTRAINT IF EXISTS replay_duracao_segundos_check;
ALTER TABLE replay
  ADD CONSTRAINT replay_duracao_segundos_check CHECK (duracao_segundos BETWEEN 1 AND 120);

COMMIT;
