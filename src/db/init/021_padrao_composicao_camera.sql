BEGIN;

-- Alinha o default da arte de fundo ao padrão do agente. As linhas existentes não mudam.
ALTER TABLE camera_composicao ALTER COLUMN arte_fundo SET DEFAULT 'padrao';

COMMIT;
