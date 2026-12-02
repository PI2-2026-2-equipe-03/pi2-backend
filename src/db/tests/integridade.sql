BEGIN;

CREATE FUNCTION pg_temp.esperar_erro(nome text, esperado text, comando text)
RETURNS void AS $$
BEGIN
  EXECUTE comando;
  RAISE NOTICE 'FALHOU | % | nenhum erro lançado', nome;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE = esperado THEN
    RAISE NOTICE 'OK     | % | % | %', nome, SQLSTATE, SQLERRM;
  ELSE
    RAISE NOTICE 'FALHOU | % | esperado %, obtido % | %', nome, esperado, SQLSTATE, SQLERRM;
  END IF;
END $$ LANGUAGE plpgsql;

SELECT pg_temp.esperar_erro('FK: replay com quadra inexistente', '23503',
$q$INSERT INTO replay (id_quadra, data_geracao, hora_geracao)
   VALUES ('99999999-0000-0000-0000-000000000000', CURRENT_DATE, '10:00')$q$);

SELECT pg_temp.esperar_erro('FK: quadra com arena inexistente', '23503',
$q$INSERT INTO quadra (id_arena, nome)
   VALUES ('99999999-0000-0000-0000-000000000000', 'Quadra X')$q$);

SELECT pg_temp.esperar_erro('FK: camera com quadra inexistente', '23503',
$q$INSERT INTO camera (id_quadra, identificador)
   VALUES ('99999999-0000-0000-0000-000000000000', 'CAM-X')$q$);

SELECT pg_temp.esperar_erro('FK: excluir gestor que possui arena (RESTRICT)', '23503',
$q$DELETE FROM gestor_arena WHERE id_usuario = '10000000-0000-0000-0000-000000000001'$q$);

SELECT pg_temp.esperar_erro('UNIQUE: e-mail duplicado', '23505',
$q$INSERT INTO usuario (nome, email, senha_hash)
   VALUES ('Duplicado', 'carlos.mendes@example.com', 'hash')$q$);

SELECT pg_temp.esperar_erro('UNIQUE: patrocinador repetido para o mesmo gestor', '23505',
$q$INSERT INTO patrocinador (id_gestor, nome, duracao, valor)
   VALUES ('10000000-0000-0000-0000-000000000001', 'Academia Força Total', 10, 100)$q$);

SELECT pg_temp.esperar_erro('UNIQUE: CPF duplicado em gestor_arena', '23505',
$q$INSERT INTO gestor_arena (id_usuario, razao_social, cpf, endereco)
   VALUES ('20000000-0000-0000-0000-000000000001', 'X LTDA', '10000000001', 'Rua X')$q$);

SELECT pg_temp.esperar_erro('NOT NULL: usuário sem senha_hash', '23502',
$q$INSERT INTO usuario (nome, email) VALUES ('Sem senha', 'semsenha@example.com')$q$);

SELECT pg_temp.esperar_erro('CHECK: status de replay inválido', '23514',
$q$INSERT INTO replay (id_quadra, data_geracao, hora_geracao, status)
   VALUES ('40000000-0000-0000-0000-000000000001', CURRENT_DATE, '10:00', 'invalido')$q$);

SELECT pg_temp.esperar_erro('CHECK: CPF com formato inválido', '23514',
$q$INSERT INTO gestor_arena (id_usuario, razao_social, cpf, endereco)
   VALUES ('20000000-0000-0000-0000-000000000002', 'X LTDA', 'abc', 'Rua X')$q$);

SELECT pg_temp.esperar_erro('CHECK: duração de patrocinador <= 0', '23514',
$q$INSERT INTO patrocinador (id_gestor, nome, duracao, valor)
   VALUES ('10000000-0000-0000-0000-000000000001', 'Novo', 0, 100)$q$);

SELECT pg_temp.esperar_erro('UNIQUE: e-mail duplicado com caixa diferente', '23505',
$q$INSERT INTO usuario (nome, email, senha_hash)
   VALUES ('Duplicado', 'Carlos.Mendes@example.com', 'hash')$q$);

SELECT pg_temp.esperar_erro('UNIQUE: telefone duplicado normalizado', '23505',
$q$INSERT INTO usuario (nome, email, telefone) VALUES ('Tel', 'tel@example.com', '(91) 99999-0001')$q$);

SELECT pg_temp.esperar_erro('CHECK: replay com duração diferente de 30s', '23514',
$q$INSERT INTO replay (id_quadra, data_geracao, hora_geracao, duracao_segundos)
   VALUES ('40000000-0000-0000-0000-000000000001', CURRENT_DATE, '10:00', 60)$q$);

SELECT pg_temp.esperar_erro('CHECK: motivo de auditoria curto', '23514',
$q$INSERT INTO replay_auditoria (id_replay, id_auth, motivo)
   VALUES ('60000000-0000-0000-0000-000000000001', gen_random_uuid(), 'ab')$q$);

SELECT pg_temp.esperar_erro('CHECK: código de arena inválido', '23514',
$q$UPDATE arena SET codigo_arena = 'ARENA-0O1I' WHERE id_arena = '30000000-0000-0000-0000-000000000001'$q$);

SELECT pg_temp.esperar_erro('UNIQUE: duas solicitações pendentes do mesmo usuário', '23505',
$q$INSERT INTO manager_request (id_usuario,cpf,razao_social,quantidade_quadra,logradouro,bairro,cep,cidade,estado)
   SELECT '20000000-0000-0000-0000-000000000002','52998224725','X',1,'R','B','60000000','C','CE'
   FROM generate_series(1,2)$q$);
   
ROLLBACK;