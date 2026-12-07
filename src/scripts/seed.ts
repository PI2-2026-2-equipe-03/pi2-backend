// Seed de demonstração (Marco Final). Somente dados sintéticos; idempotente.
// Uso: npm run db:seed   (rode de novo perto da demo: os replays duram 7 dias)
import { createPostgresPool } from '../lib/postgres.js'
import { hashPassword } from '../lib/password.js'

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('Defina DATABASE_URL')

const REPLAYS_PER_COURT = 14
const uid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`

type Role = 'ADM' | 'CLI' | 'USR'
const users: { role: Role; name: string; email: string; phone: string; password: string; razao?: string; cpf?: string; cnpj?: string; endereco?: string }[] = [
    { role: 'ADM', name: 'Administrador Teste', email: 'adm@tagravado.test', phone: '85900000001', password: 'Adm@Tagravado2026' },
    {
        role: 'CLI', name: 'Cliente Teste', email: 'cli@tagravado.test', phone: '85900000002', password: 'Cli@Tagravado2026',
        razao: 'Arena Cliente Teste LTDA', cpf: '90000000001', cnpj: '90000000000001', endereco: 'Av. Zezé Diogo, 100, Fortaleza - CE'
    },
    {
        role: 'CLI', name: 'Gestor Litoral Teste', email: 'gestor2@tagravado.test', phone: '85900000004', password: 'Ges@Tagravado2026',
        razao: 'Litoral Esportes Teste LTDA', cpf: '90000000002', cnpj: '90000000000002', endereco: 'Rua das Dunas, 50, Caucaia - CE'
    },
    { role: 'USR', name: 'Usuario Teste', email: 'usr@tagravado.test', phone: '85900000003', password: 'Usr@Tagravado2026' },
    { role: 'USR', name: 'Atleta Teste', email: 'atleta@tagravado.test', phone: '85900000005', password: 'Atl@Tagravado2026' },
]

// owner: índice do gestor em `users` filtrado por CLI (0 = cli@, 1 = gestor2@)
const arenas = [
    { owner: 0, code: 'PF', nome: 'Arena Praia do Futuro', cidade: 'Fortaleza', endereco: 'Av. Zezé Diogo, 1200', courts: 4 },
    { owner: 0, code: 'MB', nome: 'Arena Meireles Beach', cidade: 'Fortaleza', endereco: 'Av. Beira Mar, 3000', courts: 3 },
    { owner: 0, code: 'CR', nome: 'Arena Sertão Sports', cidade: 'Crateús', endereco: 'Rua Dr. Zé Lopes, 450', courts: 3 },
    { owner: 1, code: 'JE', nome: 'Arena Jeri Beach', cidade: 'Jijoca de Jericoacoara', endereco: 'Rua Principal, 80', courts: 3 },
    { owner: 1, code: 'CU', nome: 'Arena Cumbuco Sports', cidade: 'Caucaia', endereco: 'Av. do Kite, 220', courts: 3 },
    { owner: 1, code: 'SO', nome: 'Arena Sobral Esportes', cidade: 'Sobral', endereco: 'Av. John Sanford, 700', courts: 2, off: [2] },
]

const sponsors = [
    [['Açaí da Praia', 10, 300], ['Clínica Fisio Move', 15, 450], ['Supermercado Ponto Bom', 20, 600]],
    [['Ótica Horizonte', 10, 280], ['Distribuidora Jangada', 15, 520], ['Academia Pulso', 20, 380]],
] as const

const pool = createPostgresPool(connectionString, 1)
const client = await pool.connect()

try {
    await client.query('BEGIN')

    const userIds: string[] = []
    for (const u of users) {
        await client.query(
            `INSERT INTO "user"(name,email,"emailVerified",phone) VALUES($1,$2,true,$3) ON CONFLICT (email) DO NOTHING`,
            [u.name, u.email, u.phone])
        const authId = (await client.query(`SELECT id FROM "user" WHERE email=$1`, [u.email])).rows[0].id
        const hash = await hashPassword(u.password)
        await client.query(`UPDATE account SET password=$2,"updatedAt"=now() WHERE "userId"=$1::uuid AND "providerId"='credential'`, [authId, hash])
        await client.query(
            `INSERT INTO account("accountId","providerId","userId",password,"updatedAt")
       SELECT $1::text,'credential',$1::uuid,$2,now()
       WHERE NOT EXISTS (SELECT 1 FROM account WHERE "userId"=$1::uuid AND "providerId"='credential')`,
            [authId, hash])
        const id = (await client.query(`SELECT id_usuario FROM usuario_auth WHERE id_auth=$1`, [authId])).rows[0].id_usuario
        userIds.push(id)
        if (u.role === 'ADM') await client.query(`INSERT INTO administrador(id_usuario) VALUES($1) ON CONFLICT DO NOTHING`, [id])
        if (u.role === 'CLI') await client.query(
            `INSERT INTO gestor_arena(id_usuario,razao_social,cpf,cnpj,endereco) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
            [id, u.razao, u.cpf, u.cnpj, u.endereco])
    }
    const managerIds = users.flatMap((u, i) => (u.role === 'CLI' ? [userIds[i]] : []))

    const courtIds: string[] = []
    const courtsByManager: string[][] = [[], []]
    let arenaSeq = 0, courtSeq = 0, cameraSeq = 0
    for (const a of arenas) {
        const arenaId = uid('8a000000', ++arenaSeq)
        await client.query(
            `INSERT INTO arena(id_arena,id_gestor,nome,cidade,endereco) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
            [arenaId, managerIds[a.owner], a.nome, a.cidade, a.endereco])
        for (let n = 1; n <= a.courts; n++) {
            const courtId = uid('8c000000', ++courtSeq)
            const off = a.off?.includes(n) ?? false
            await client.query(
                `INSERT INTO quadra(id_quadra,id_arena,nome,disponivel) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
                [courtId, arenaId, `Quadra ${n}`, !off])
            await client.query(
                `INSERT INTO camera(id_camera,id_quadra,identificador,status) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
                [uid('8d000000', ++cameraSeq), courtId, `CAM-${a.code}-${n}`, off ? 'inativa' : 'ativa'])
            if (n === 1) await client.query(
                `INSERT INTO camera(id_camera,id_quadra,identificador,status) VALUES($1,$2,$3,'manutencao') ON CONFLICT DO NOTHING`,
                [uid('8d000000', ++cameraSeq), courtId, `CAM-${a.code}-${n}B`])
            courtIds.push(courtId)
            courtsByManager[a.owner].push(courtId)
        }
    }

    let sponsorSeq = 0
    for (let m = 0; m < 2; m++) {
        for (let j = 0; j < sponsors[m].length; j++) {
            const [nome, duracao, valor] = sponsors[m][j]
            const sponsorId = uid('8e000000', ++sponsorSeq)
            await client.query(
                `INSERT INTO patrocinador(id_patrocinador,id_gestor,nome,foto_url,duracao,valor) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
                [sponsorId, managerIds[m], nome, `https://example.com/logos/demo-${sponsorSeq}.png`, duracao, valor])
            // cada quadra recebe 2 dos 3 patrocinadores do gestor
            for (const [idx, courtId] of courtsByManager[m].entries()) {
                if ((idx + j) % 3 === 0) continue
                await client.query(`INSERT INTO quadra_patrocinador(id_quadra,id_patrocinador) VALUES($1,$2) ON CONFLICT DO NOTHING`, [courtId, sponsorId])
            }
        }
    }

    // Replays: recria os das quadras de demonstração com datas relativas a agora (retenção de 168 h).
    const ids = courtIds
    await client.query(`DELETE FROM replay_download_event WHERE id_replay IN (SELECT id_replay FROM replay WHERE id_quadra = ANY($1::uuid[]))`, [ids])
    await client.query(`DELETE FROM replay_auditoria WHERE id_replay IN (SELECT id_replay FROM replay WHERE id_quadra = ANY($1::uuid[]))`, [ids])
    await client.query(`DELETE FROM media_deletion_job WHERE id_replay IN (SELECT id_replay FROM replay WHERE id_quadra = ANY($1::uuid[]))`, [ids])
    await client.query(`DELETE FROM gravacao_log WHERE id_quadra = ANY($1::uuid[])`, [ids])
    await client.query(`DELETE FROM replay WHERE id_quadra = ANY($1::uuid[])`, [ids])

    const inserted = await client.query(
        `WITH slots AS (
       SELECT q.id_quadra, k,
         (now() AT TIME ZONE 'America/Fortaleza')::date - (k % 6) AS dia,
         make_time(7 + abs(hashtext(q.id_quadra::text || k::text)) % 16,
                   (abs(hashtext(k::text || q.id_quadra::text)) % 12) * 5, 0) AS hora
       FROM quadra q, generate_series(0, $2::int - 1) k
       WHERE q.id_quadra = ANY($1::uuid[]) AND q.disponivel
     ), stamped AS (
       SELECT *, (dia + hora) AT TIME ZONE 'America/Fortaleza' AS stamp FROM slots
     ), novos AS (
       INSERT INTO replay (id_replay, id_quadra, arquivo_url, data_geracao, hora_geracao, status,
                           duracao_segundos, patrocinadores, criado_em, expira_em)
       SELECT md5('demo-replay-' || id_quadra || '-' || k)::uuid, id_quadra,
              'https://example.com/replays/demo-' || substr(md5(id_quadra::text || k::text), 1, 8) || '.mp4',
              dia, hora, 'disponivel', 30,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id_patrocinador, 'name', p.nome, 'imageUrl', p.foto_url)
                                         ORDER BY p.id_patrocinador)
                          FROM quadra_patrocinador qp JOIN patrocinador p ON p.id_patrocinador = qp.id_patrocinador
                         WHERE qp.id_quadra = s.id_quadra), '[]'::jsonb),
              stamp, stamp + INTERVAL '168 hours'
       FROM stamped s
       WHERE stamp <= now() - INTERVAL '5 minutes'
       RETURNING id_replay, id_quadra, criado_em
     ), logs AS (
       INSERT INTO gravacao_log (id_quadra, id_camera, id_replay, origem, resultado, criado_em)
       SELECT n.id_quadra,
              (SELECT id_camera FROM camera c WHERE c.id_quadra = n.id_quadra AND c.status = 'ativa' ORDER BY identificador LIMIT 1),
              n.id_replay, 'botoeira', 'sucesso', n.criado_em
       FROM novos n
     )
     SELECT count(*)::int AS total FROM novos`,
        [ids, REPLAYS_PER_COURT])

    await client.query(
        `INSERT INTO gravacao_log (id_quadra, id_camera, origem, resultado, erro_mensagem)
     SELECT q.id_quadra, (SELECT id_camera FROM camera c WHERE c.id_quadra = q.id_quadra AND c.status = 'ativa' LIMIT 1),
            'botoeira', 'falha', 'Falha no recorte do vídeo informada pelo agente'
     FROM quadra q WHERE q.id_quadra = ANY($1::uuid[]) AND q.disponivel`, [ids])

    await client.query('COMMIT')
    console.log(`Seed concluído: ${users.length} usuários, ${arenas.length} arenas, ${courtIds.length} quadras, ${inserted.rows[0].total} replays disponíveis`)
} catch (error) {
    await client.query('ROLLBACK')
    throw error
} finally {
    client.release()
    await pool.end()
}