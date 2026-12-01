-- Código legível da arena (ARENA-XXXX), usado para identificá-la na integração com o agente.
-- O id_arena (UUID) continua sendo a chave das junções; o código apenas identifica (não autentica).
-- Alfabeto de 32 caracteres, sem os ambíguos 0, O, 1 e I: 32^4 = 1.048.576 combinações.
BEGIN;

-- Usa os 4 primeiros bytes de um UUID v4 (totalmente aleatórios, gerador seguro).
-- Como 256 é múltiplo de 32, byte % 32 não enviesa a distribuição.
CREATE OR REPLACE FUNCTION gerar_codigo_arena() RETURNS VARCHAR(10)
LANGUAGE sql VOLATILE AS $$
  SELECT 'ARENA-' || string_agg(substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ', get_byte(b, i) % 32 + 1, 1), '' ORDER BY i)
    FROM (SELECT uuid_send(gen_random_uuid()) AS b) r, generate_series(0, 3) AS i
$$;

ALTER TABLE arena ADD COLUMN codigo_arena VARCHAR(10);

-- Preenche as arenas existentes sem repetir código.
DO $$
DECLARE
  arena_id UUID;
  novo VARCHAR(10);
BEGIN
  FOR arena_id IN SELECT id_arena FROM arena WHERE codigo_arena IS NULL LOOP
    LOOP
      novo := gerar_codigo_arena();
      EXIT WHEN NOT EXISTS (SELECT 1 FROM arena WHERE codigo_arena = novo);
    END LOOP;
    UPDATE arena SET codigo_arena = novo WHERE id_arena = arena_id;
  END LOOP;
END $$;

-- Conflitos de unicidade em novos cadastros são tratados com nova tentativa na aplicação.
ALTER TABLE arena
  ALTER COLUMN codigo_arena SET DEFAULT gerar_codigo_arena(),
  ALTER COLUMN codigo_arena SET NOT NULL,
  ADD CONSTRAINT uq_arena_codigo UNIQUE (codigo_arena),
  ADD CONSTRAINT chk_arena_codigo_formato CHECK (codigo_arena ~ '^ARENA-[2-9A-HJ-NP-Z]{4}$');

COMMIT;
