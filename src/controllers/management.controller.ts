import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireAuth } from '../middlewares/require-auth.js'
import { HttpError, parse, uuid } from '../http/errors.js'
import { docOnly } from '../schemas/doc-only.js'
import { requireRole } from '../middlewares/require-role.js'
import {
    errorSchema,
    adminMetricsSchema,
    managerMetricsSchema,
    managerRequestBodySchema,
    managerRequestParamsSchema,
    managerRequestStatusSchema,
    managerRequestResponseSchema,
    data,
    managerRequestsQuerySchema,
    managerRequestListItemSchema,
    managerItemSchema,
    managersQuerySchema,
    arenaParamsSchema,
    agentTokenResponseSchema,
    revokeAgentTokenResponseSchema,
    arenaAgentTokenSchema,
    arenasQuerySchema,
    paginatedData,
} from '../schemas/api.js'
import { issueAgentToken, revokeAgentToken } from '../services/agent-token.js'
import { notify } from '../services/notifications.js'
import { managerApprovedEmail, managerRejectedEmail } from '../services/email-templates.js'

const security: { [key: string]: string[] }[] = [
    { bearerAuth: [] },
    { cookieAuth: [] },
]

// Identidade no banco do produto (id no espaço de ids do produto + perfil),
// separada da sessão de auth que só garante o id_auth.
async function quemSou(app: FastifyInstance, authId: string) {
    const r = await app.pg.query(
        `SELECT ua.id_usuario AS id, p.codigo FROM usuario_auth ua
     JOIN usuario u ON u.id_usuario = ua.id_usuario
     JOIN perfil p ON p.id_perfil = u.id_perfil WHERE ua.id_auth = $1`, [authId])
    return r.rows[0] as { id: string; codigo: 'ADM' | 'CLI' | 'USR' }
}


export async function managementController(app: FastifyInstance) {
    app.get('/admin/metrics', {
        ...docOnly, preHandler: [requireAuth, requireRole('ADM')],
        schema: {
            tags: ['metrics'], summary: 'Métricas do administrador', security,
            response: { 200: adminMetricsSchema, 401: errorSchema, 403: errorSchema },
        },
    }, async request => {
        const admin = await app.pg.query(`SELECT 1 FROM administrador ad JOIN usuario_auth ua ON ua.id_usuario=ad.id_usuario WHERE ua.id_auth=$1`, [request.authUser!.id])
        if (!admin.rowCount) throw new HttpError(403, 'Apenas administradores podem consultar estas métricas')
        const counts = await app.pg.query(`SELECT
      (SELECT count(DISTINCT "userId")::int FROM "session" WHERE "expiresAt">now()) AS "activeUsers",
      (SELECT count(*)::int FROM quadra) AS "totalCourts",
      (SELECT count(*)::int FROM replay WHERE status<>'excluido' AND expira_em>now()) AS "totalReplays"`)
        const accessed = await app.pg.query(`SELECT q.id_quadra AS "courtId",q.nome AS name,count(e.id)::int AS accesses
      FROM quadra q JOIN replay r ON r.id_quadra=q.id_quadra JOIN replay_download_event e ON e.id_replay=r.id_replay
      GROUP BY q.id_quadra ORDER BY accesses DESC,q.id_quadra LIMIT 5`)
        return { ...counts.rows[0], mostAccessedCourts: accessed.rows }
    })

    // Gera o token do agente da arena (exibido uma única vez) e desativa os tokens anteriores.
    app.post('/arenas/:id/agent-token', {
        ...docOnly, preHandler: [requireAuth, requireRole('ADM')],
        schema: {
            tags: ['arenas'], summary: 'Gerar token do agente da arena', security,
            params: arenaParamsSchema,
            response: { 201: agentTokenResponseSchema, 400: errorSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema },
        },
    }, async (request, reply) => {
        const { id } = parse(z.object({ id: uuid }), request.params)
        const result = await issueAgentToken(app.pg, id)
        if (!result.ok) throw new HttpError(404, 'Arena não encontrada', 'NOT_FOUND')
        const { agentId, arenaId, arenaCode, token, revokedAgents } = result.issued
        request.log.info({ agentId, arenaId, arenaCode, revokedAgents }, 'Token do agente gerado')
        return reply.code(201).header('cache-control', 'no-store').send({ agentId, arenaId, arenaCode, token, revokedAgents })
    })

    // Revoga o token ativo da arena sem gerar outro (desativa o agente; a linha fica como histórico).
    app.delete('/arenas/:id/agent-token', {
        ...docOnly, preHandler: [requireAuth, requireRole('ADM')],
        schema: {
            tags: ['arenas'], summary: 'Revogar token do agente da arena', security,
            params: arenaParamsSchema,
            response: { 200: revokeAgentTokenResponseSchema, 400: errorSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema },
        },
    }, async request => {
        const { id } = parse(z.object({ id: uuid }), request.params)
        const result = await revokeAgentToken(app.pg, id)
        if (!result.ok) throw new HttpError(404, 'Arena não encontrada', 'NOT_FOUND')
        request.log.info(result.revoked, 'Token do agente revogado')
        return result.revoked
    })

    // Arenas com o status do token do agente, para a interface decidir entre gerar, gerar novo ou revogar.
    app.get('/arenas/agent-tokens', {
        ...docOnly, preHandler: [requireAuth, requireRole('ADM')],
        schema: {
            tags: ['arenas'], summary: 'Listar arenas com o status do token do agente', security,
            querystring: arenasQuerySchema,
            response: { 200: paginatedData(z.array(arenaAgentTokenSchema)), 400: errorSchema, 401: errorSchema, 403: errorSchema },
        },
    }, async request => {
        const { cidade, q, page, limit } = parse(arenasQuerySchema, request.query)
        const filters = [cidade?.trim() || null, q?.trim() || null]
        const where = `($1::text IS NULL OR a.cidade ILIKE '%' || $1 || '%') AND ($2::text IS NULL OR a.nome ILIKE '%' || $2 || '%')`
        const [list, count] = await Promise.all([
            app.pg.query(`SELECT a.id_arena AS id, a.codigo_arena AS codigo, a.nome, a.cidade, ag.id_agente, ag.criado_em, ag.ultimo_contato_em
      FROM arena a
      LEFT JOIN LATERAL (SELECT id_agente, criado_em, ultimo_contato_em FROM agente
        WHERE id_arena = a.id_arena AND ativo ORDER BY criado_em DESC LIMIT 1) ag ON true
      WHERE ${where} ORDER BY a.nome, a.id_arena LIMIT $3 OFFSET $4`, [...filters, limit, (page - 1) * limit]),
            app.pg.query(`SELECT count(*)::int AS total FROM arena a WHERE ${where}`, filters),
        ])
        const total = count.rows[0].total
        return {
            data: list.rows.map(r => ({
                id: r.id, codigo: r.codigo, nome: r.nome, cidade: r.cidade,
                agent: r.id_agente ? {
                    id: r.id_agente,
                    createdAt: new Date(r.criado_em).toISOString(),
                    lastContactAt: r.ultimo_contato_em ? new Date(r.ultimo_contato_em).toISOString() : null,
                } : null,
            })),
            pagination: { total, totalPages: Math.ceil(total / limit), currentPage: page, limit },
        }
    })

    // Gestores de arena para o seletor de cliente do cadastro de arenas (F7-03).
    // O id devolvido é o gestor_arena.id_usuario, que o POST /arenas espera em clienteId.
    app.get('/managers', {
        ...docOnly, preHandler: [requireAuth, requireRole('ADM')],
        schema: {
            tags: ['arenas'], summary: 'Listar gestores de arena', security,
            querystring: managersQuerySchema,
            response: { 200: paginatedData(z.array(managerItemSchema)), 400: errorSchema, 401: errorSchema, 403: errorSchema },
        },
    }, async request => {
        const { q, page, limit } = parse(managersQuerySchema, request.query)
        const me = await quemSou(app, request.authUser!.id)
        if (me.codigo !== 'ADM') throw new HttpError(403, 'Apenas administradores podem listar gestores')
        const like = q ? `%${q}%` : null
        const where = '($1::text IS NULL OR u.nome ILIKE $1 OR u.email ILIKE $1)'
        const [list, count] = await Promise.all([
            app.pg.query(`SELECT ga.id_usuario::text AS id, u.nome AS name, u.email AS email
      FROM gestor_arena ga JOIN usuario u ON u.id_usuario = ga.id_usuario
      WHERE ${where} ORDER BY u.nome, u.email LIMIT $2 OFFSET $3`, [like, limit, (page - 1) * limit]),
            app.pg.query(`SELECT count(*)::int AS total FROM gestor_arena ga JOIN usuario u ON u.id_usuario = ga.id_usuario WHERE ${where}`, [like]),
        ])
        const total = count.rows[0].total
        return { data: list.rows, pagination: { total, totalPages: Math.ceil(total / limit), currentPage: page, limit } }
    })

    app.get('/manager/metrics', {
        ...docOnly, preHandler: [requireAuth, requireRole('CLI', 'ADM')],
        schema: {
            tags: ['metrics'], summary: 'Métricas do gestor', security,
            response: { 200: managerMetricsSchema, 401: errorSchema, 403: errorSchema },
        },
    }, async request => {
        const manager = await app.pg.query(`SELECT ga.id_usuario FROM gestor_arena ga JOIN usuario_auth ua ON ua.id_usuario=ga.id_usuario WHERE ua.id_auth=$1`, [request.authUser!.id])
        if (!manager.rowCount) throw new HttpError(403, 'Apenas gestores podem consultar estas métricas')
        const managerId = manager.rows[0].id_usuario
        const counts = await app.pg.query(`SELECT
      (SELECT count(*)::int FROM replay r JOIN quadra q ON q.id_quadra=r.id_quadra JOIN arena a ON a.id_arena=q.id_arena
        WHERE a.id_gestor=$1 AND r.status<>'excluido' AND r.expira_em>now()) AS "totalReplays",
      (SELECT count(*)::int FROM patrocinador WHERE id_gestor=$1) AS "totalSponsors"`, [managerId])
        const courts = await app.pg.query(`SELECT q.id_quadra AS id,q.nome AS name,count(r.id_replay)::int AS replays
      FROM quadra q JOIN arena a ON a.id_arena=q.id_arena LEFT JOIN replay r ON r.id_quadra=q.id_quadra AND r.status<>'excluido' AND r.expira_em>now()
      WHERE a.id_gestor=$1 GROUP BY q.id_quadra ORDER BY q.id_quadra`, [managerId])
        const peaks = await app.pg.query(`SELECT to_char(e.criado_em AT TIME ZONE 'America/Fortaleza','HH24:00') AS hour,count(*)::int AS accesses
      FROM replay_download_event e JOIN replay r ON r.id_replay=e.id_replay JOIN quadra q ON q.id_quadra=r.id_quadra JOIN arena a ON a.id_arena=q.id_arena
      WHERE a.id_gestor=$1 GROUP BY hour ORDER BY accesses DESC,hour LIMIT 5`, [managerId])
        return { ...counts.rows[0], peakHours: peaks.rows, courts: courts.rows }
    })

    app.get('/manager-requests', {
        ...docOnly,
        preHandler: [requireAuth, requireRole('ADM')],
        schema: {
            tags: ['manager-requests'],
            summary: 'Listar solicitações de gestor',
            security,
            querystring: managerRequestsQuerySchema,
            response: {
                200: data(z.array(managerRequestListItemSchema)),
                400: errorSchema,
                401: errorSchema,
                403: errorSchema,
            },
        },
    }, async request => {
        const { status } = parse(managerRequestsQuerySchema, request.query)
        const result = await app.pg.query(
            `SELECT mr.id, mr.id_usuario, u.nome, u.email, mr.cpf, mr.cnpj, mr.razao_social,
            mr.quantidade_quadra, mr.logradouro, mr.bairro, mr.cep, mr.cidade, mr.estado,
            mr.status, mr.criado_em, mr.analisado_em, mr.analisado_por
     FROM manager_request mr
     JOIN usuario u ON u.id_usuario = mr.id_usuario
     WHERE ($1::text IS NULL OR mr.status = $1)
     ORDER BY mr.criado_em DESC, mr.id DESC`,
            [status ?? null],
        )
        return {
            data: result.rows.map(r => ({
                id: Number(r.id),
                user: { id: r.id_usuario, name: r.nome, email: r.email },
                cpf: r.cpf,
                cnpj: r.cnpj,
                companyName: r.razao_social,
                courtQuantity: r.quantidade_quadra,
                address: {
                    street: r.logradouro,
                    neighborhood: r.bairro,
                    zipCode: r.cep,
                    city: r.cidade,
                    state: r.estado,
                },
                status: r.status,
                createdAt: new Date(r.criado_em).toISOString(),
                reviewedAt: r.analisado_em ? new Date(r.analisado_em).toISOString() : null,
                reviewedBy: r.analisado_por,
            })),
        }
    })

    app.patch('/manager-requests/:id', {
        ...docOnly,
        preHandler: [requireAuth, requireRole('ADM')],
        schema: {
            tags: ['manager-requests'],
            summary: 'Aprovar ou rejeitar solicitação de gestor',
            security,
            params: managerRequestParamsSchema,
            body: managerRequestStatusSchema,
            response: {
                200: managerRequestResponseSchema,
                400: errorSchema,
                401: errorSchema,
                403: errorSchema,
                404: errorSchema,
                409: errorSchema,
            },
        },
    }, async (request, reply) => {
        const { id } = parse(managerRequestParamsSchema, request.params)
        const { status } = parse(managerRequestStatusSchema, request.body)
        const client = await app.pg.connect()

        try {
            await client.query('BEGIN')

            const admin = await client.query(
                `SELECT ad.id_usuario
         FROM administrador ad
         JOIN usuario_auth ua ON ua.id_usuario = ad.id_usuario
         WHERE ua.id_auth = $1`,
                [request.authUser!.id],
            )

            if (!admin.rowCount) {
                throw new HttpError(
                    403,
                    'Apenas administradores podem analisar solicitações',
                )
            }

            const found = await client.query(
                `SELECT *
         FROM manager_request
         WHERE id = $1
         FOR UPDATE`,
                [id],
            )

            if (!found.rowCount) {
                throw new HttpError(404, 'Solicitação não encontrada', 'NOT_FOUND')
            }

            const managerRequest = found.rows[0]

            if (managerRequest.status !== 'PENDING') {
                throw new HttpError(
                    409,
                    'Esta solicitação já foi analisada',
                    'CONFLICT',
                )
            }

            if (status === 'APPROVED') {
                const address = [
                    managerRequest.logradouro,
                    managerRequest.bairro,
                    managerRequest.cep,
                    `${managerRequest.cidade} - ${managerRequest.estado}`,
                ].join(', ')

                await client.query(
                    `INSERT INTO gestor_arena (
            id_usuario, razao_social, cpf, cnpj, endereco
          )
          VALUES ($1, $2, $3, $4, $5)`,
                    [
                        managerRequest.id_usuario,
                        managerRequest.razao_social,
                        managerRequest.cpf,
                        managerRequest.cnpj,
                        address,
                    ],
                )

                await client.query(
                    `UPDATE usuario SET id_perfil = 2 WHERE id_usuario = $1 AND id_perfil = 3`,
                    [managerRequest.id_usuario],
                )
            }

            const result = await client.query(
                `UPDATE manager_request
         SET status = $1,
             analisado_em = now(),
             analisado_por = $2
         WHERE id = $3
         RETURNING id, id_usuario AS "userId", status`,
                [status, admin.rows[0].id_usuario, id],
            )

            // E-mail do solicitante lido na própria transação (sem conexão extra); o aviso sai depois do COMMIT
            // (RF-13), sem alterar a resposta se falhar. O guard "status !== PENDING → 409" garante um único
            // aviso por solicitação, já que o SMTP não tem idempotência.
            const recipient = (await client.query<{ email: string }>('SELECT email FROM usuario WHERE id_usuario = $1', [managerRequest.id_usuario])).rows[0]?.email

            await client.query('COMMIT')

            if (recipient) {
                await notify(request.log, recipient, status === 'APPROVED' ? managerApprovedEmail() : managerRejectedEmail(),
                    { flow: 'manager-request', managerRequestId: id, status })
            }

            return reply.code(200).send({
                id: Number(result.rows[0].id),
                userId: result.rows[0].userId,
                status: result.rows[0].status,
                message: status === 'APPROVED'
                    ? 'Solicitação aprovada com sucesso.'
                    : 'Solicitação rejeitada com sucesso.',
            })
        } catch (error) {
            await client.query('ROLLBACK')
            throw error
        } finally {
            client.release()
        }
    })
    app.post('/manager-requests', {
        ...docOnly,
        preHandler: requireAuth,
        schema: {
            tags: ['manager-requests'],
            summary: 'Solicitar cadastro como gestor de arena',
            security,
            body: managerRequestBodySchema,
            response: {
                201: managerRequestResponseSchema,
                400: errorSchema,
                401: errorSchema,
                409: errorSchema,
            },
        },
    }, async (request, reply) => {
        const data = parse(managerRequestBodySchema, request.body)
        const client = await app.pg.connect()

        try {
            await client.query('BEGIN')

            const user = await client.query(
                `SELECT id_usuario
         FROM usuario_auth
         WHERE id_auth = $1
         FOR SHARE`,
                [request.authUser!.id],
            )

            if (!user.rowCount) {
                throw new HttpError(401, 'Não foi possível identificar o usuário autenticado')
            }

            const userId = user.rows[0].id_usuario

            const existingManager = await client.query(
                `SELECT 1
         FROM gestor_arena
         WHERE id_usuario = $1
            OR cpf = $2
            OR ($3::char(14) IS NOT NULL AND cnpj = $3)
         LIMIT 1`,
                [userId, data.cpf, data.cnpj ?? null],
            )

            if (existingManager.rowCount) {
                throw new HttpError(
                    409,
                    'Este usuário ou documento já está vinculado a um gestor',
                    'CONFLICT',
                )
            }

            const result = await client.query(
                `INSERT INTO manager_request (
          id_usuario, cpf, cnpj, razao_social, quantidade_quadra,
          logradouro, bairro, cep, cidade, estado
        )
        SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
        WHERE NOT EXISTS (
          SELECT 1
          FROM manager_request
          WHERE id_usuario = $1 AND status = 'PENDING'
        )
        RETURNING id, id_usuario AS "userId", status`,
                [
                    userId,
                    data.cpf,
                    data.cnpj ?? null,
                    data.companyName,
                    data.courtQuantity,
                    data.address.street,
                    data.address.neighborhood,
                    data.address.zipCode,
                    data.address.city,
                    data.address.state.toUpperCase(),
                ],
            )

            if (!result.rowCount) {
                throw new HttpError(
                    409,
                    'Você já possui uma solicitação pendente',
                    'CONFLICT',
                )
            }

            await client.query('COMMIT')

            return reply.code(201).send({
                id: Number(result.rows[0].id),
                userId: result.rows[0].userId,
                status: result.rows[0].status,
                message: 'Solicitação enviada. Aguarde a análise dos administradores.',
            })
        } catch (error) {
            await client.query('ROLLBACK')
            throw error
        } finally {
            client.release()
        }
    })
}
