import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { parse, uuid } from "../http/errors.js";
import { docOnly } from "../schemas/doc-only.js";
import { data, errorSchema, paginatedData, quadraSchema, quadrasQuerySchema, recordingLogSchema, recordingLogsQuerySchema } from "../schemas/api.js";
import { listarLogsPorQuadra } from "../repositories/recording-log.repository.js";
import { requireAuth } from "../middlewares/require-auth.js";
import { requireRole } from "../middlewares/require-role.js";
import { HttpError, replayParams } from "../http/errors.js";
import { messageSchema, quadraCreateBodySchema, quadraUpdateBodySchema } from "../schemas/api.js";
import { enqueueObjectDeletion, managedFrameKey } from "../services/object-deletion.js";

const security: { [key: string]: string[] }[] = [{ bearerAuth: [] }, { cookieAuth: [] }];
const fotoUrl = z.string().trim().max(500).nullable().optional();
const createSchema = z.object({ arenaId: uuid, nome: z.string().trim().min(1).max(100), fotoUrl }).strict();
const updateSchema = z.object({
    nome: z.string().trim().min(1).max(100).optional(),
    disponivel: z.boolean().optional(),
    fotoUrl,
}).strict().refine(v => Object.keys(v).length > 0, 'Informe ao menos um campo');

const COLS = `q.id_quadra AS id, q.id_arena AS "arenaId", q.nome, q.disponivel, q.foto_url AS "fotoUrl"`;
const permissao = `
  EXISTS(SELECT 1 FROM usuario_auth ua WHERE ua.id_usuario = a.id_gestor AND ua.id_auth = $2) AS owner,
  EXISTS(SELECT 1 FROM usuario_auth ua JOIN administrador ad ON ad.id_usuario = ua.id_usuario WHERE ua.id_auth = $2) AS admin`;

async function quemSou(app: FastifyInstance, authId: string) {
    const r = await app.pg.query(
        `SELECT ua.id_usuario AS id, p.codigo FROM usuario_auth ua
     JOIN usuario u ON u.id_usuario = ua.id_usuario
     JOIN perfil p ON p.id_perfil = u.id_perfil WHERE ua.id_auth = $1`, [authId]);
    return r.rows[0] as { id: string; codigo: "ADM" | "CLI" | "USR" };
}

export async function quadrasController(app: FastifyInstance) {
    const r = app.withTypeProvider<ZodTypeProvider>();

    r.get("/courts",
        {
            ...docOnly,
            schema: {
                tags: ["quadras"],
                summary: "Listar quadras",
                querystring: quadrasQuerySchema,
                response: {
                    200: data(z.array(quadraSchema)),
                    400: errorSchema,
                    500: errorSchema,
                },
            },
        },
        async (request, reply) => {
            const { arenaId, disponivel } = parse(quadrasQuerySchema, request.query)

            const filtroArena = arenaId ?? null;
            const filtroDisponivel =
                disponivel === undefined ? null : disponivel === "true";

            try {
                const result = await app.pg.query(
                    `
          SELECT
            id_quadra AS id,
            id_arena AS "arenaId",
            nome,
            disponivel,
            foto_url AS "fotoUrl"
          FROM quadra
          WHERE
            ($1::uuid IS NULL OR id_arena = $1::uuid)
            AND
            ($2::boolean IS NULL OR disponivel = $2::boolean)
          ORDER BY nome ASC, id_quadra ASC
          `,
                    [filtroArena, filtroDisponivel]
                );

                return reply.code(200).send({ data: result.rows });
            } catch (error) {
                request.log.error(error, "Erro ao listar quadras");
                return reply.code(500).send({
                    error: { message: "Erro interno ao consultar quadras" },
                });
            }
        }
    );

    r.get("/courts/:id", {
        ...docOnly,
        schema: {
            tags: ["quadras"], summary: "Consultar quadra", params: replayParams,
            response: { 200: data(quadraSchema), 400: errorSchema, 404: errorSchema }
        },
    }, async request => {
        const { id } = parse(replayParams, request.params);
        const result = await app.pg.query(`SELECT ${COLS} FROM quadra q WHERE q.id_quadra = $1`, [id]);
        if (!result.rowCount) throw new HttpError(404, "Quadra não encontrada");
        return { data: result.rows[0] };
    });

    r.post("/courts", {
        ...docOnly, preHandler: [requireAuth, requireRole("CLI", "ADM")],
        schema: {
            tags: ["quadras"], summary: "Cadastrar quadra", security, body: quadraCreateBodySchema,
            response: { 201: data(quadraSchema), 400: errorSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema }
        },
    }, async (request, reply) => {
        const { arenaId, nome, fotoUrl } = parse(createSchema, request.body);
        const arena = await app.pg.query(
            `SELECT ${permissao} FROM arena a WHERE a.id_arena = $1`, [arenaId, request.authUser!.id]);
        if (!arena.rowCount) throw new HttpError(404, "Arena não encontrada");
        if (!arena.rows[0].owner && !arena.rows[0].admin) throw new HttpError(403, "Você não tem permissão para gerenciar esta arena");
        const result = await app.pg.query(
            `INSERT INTO quadra (id_arena, nome, foto_url) VALUES ($1, $2, $3)
     RETURNING id_quadra AS id, id_arena AS "arenaId", nome, disponivel, foto_url AS "fotoUrl"`, [arenaId, nome, fotoUrl ?? null]);
        return reply.code(201).send({ data: result.rows[0] });
    });

    r.patch("/courts/:id", {
        ...docOnly, preHandler: [requireAuth, requireRole("CLI", "ADM")],
        schema: {
            tags: ["quadras"], summary: "Editar quadra", security, params: replayParams, body: quadraUpdateBodySchema,
            response: { 200: data(quadraSchema), 400: errorSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema }
        },
    }, async request => {
        const { id } = parse(replayParams, request.params);
        const body = parse(updateSchema, request.body);
        const found = await app.pg.query(
            `SELECT ${permissao} FROM quadra q JOIN arena a ON a.id_arena = q.id_arena WHERE q.id_quadra = $1`,
            [id, request.authUser!.id]);
        if (!found.rowCount) throw new HttpError(404, "Quadra não encontrada");
        if (!found.rows[0].owner && !found.rows[0].admin) throw new HttpError(403, "Você não tem permissão para gerenciar esta quadra");
        const result = await app.pg.query(
            `UPDATE quadra q SET nome = COALESCE($2, nome), disponivel = COALESCE($3, disponivel),
        foto_url = CASE WHEN $5::boolean THEN $4 ELSE foto_url END
 WHERE q.id_quadra = $1 RETURNING ${COLS}`,
            [id, body.nome ?? null, body.disponivel ?? null, body.fotoUrl ?? null, 'fotoUrl' in body]);
        return { data: result.rows[0] };
    });

    r.get("/courts/mine", {
        ...docOnly, preHandler: [requireAuth, requireRole("CLI", "ADM")],
        schema: {
            tags: ["quadras"], summary: "Listar quadras para gestão (ADM: todas; CLI: só as próprias)", security,
            querystring: quadrasQuerySchema,
            response: { 200: data(z.array(quadraSchema)), 400: errorSchema, 401: errorSchema, 403: errorSchema },
        },
    }, async request => {
        const { arenaId, disponivel } = parse(quadrasQuerySchema, request.query);
        const result = await app.pg.query(
            `SELECT ${COLS} FROM quadra q JOIN arena a ON a.id_arena = q.id_arena
         WHERE ($1::uuid IS NULL OR q.id_arena = $1) AND ($2::boolean IS NULL OR q.disponivel = $2)
           AND (EXISTS(SELECT 1 FROM usuario_auth ua JOIN administrador ad ON ad.id_usuario = ua.id_usuario WHERE ua.id_auth = $3)
             OR EXISTS(SELECT 1 FROM usuario_auth ua WHERE ua.id_usuario = a.id_gestor AND ua.id_auth = $3))
         ORDER BY q.nome, q.id_quadra`,
            [arenaId ?? null, disponivel === undefined ? null : disponivel === "true", request.authUser!.id]);
        return { data: result.rows };
    });

    r.get("/courts/:id/recording-logs", {
        ...docOnly, preHandler: [requireAuth, requireRole("CLI", "ADM")],
        schema: {
            tags: ["quadras"], summary: "Listar logs de gravação da quadra", security,
            params: replayParams, querystring: recordingLogsQuerySchema,
            response: {
                200: paginatedData(z.array(recordingLogSchema)),
                400: errorSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema,
            },
        },
    }, async request => {
        const { id } = parse(replayParams, request.params);
        const { resultado, page, limit } = parse(recordingLogsQuerySchema, request.query);
        const me = await quemSou(app, request.authUser!.id);
        // ADM consulta qualquer quadra (404 se não existir); CLI só as da própria arena (403).
        const found = await app.pg.query(
            `SELECT (a.id_gestor = $2) AS owner, ($3::text = 'ADM') AS admin
      FROM quadra q JOIN arena a ON a.id_arena = q.id_arena WHERE q.id_quadra = $1`,
            [id, me.id, me.codigo]);
        if (!found.rows.length) {
            if (me.codigo === "ADM") throw new HttpError(404, "Quadra não encontrada");
            throw new HttpError(403, "Você não tem permissão para acessar os logs desta quadra");
        }
        if (!found.rows[0].owner && !found.rows[0].admin)
            throw new HttpError(403, "Você não tem permissão para acessar os logs desta quadra");
        const [logs, count] = await Promise.all([
            listarLogsPorQuadra(app.pg, id, { result: resultado, limit, offset: (page - 1) * limit }),
            app.pg.query(
                `SELECT count(*)::int AS total FROM gravacao_log
      WHERE id_quadra = $1 AND ($2::text IS NULL OR resultado = $2)`,
                [id, resultado ?? null]),
        ]);
        const total = count.rows[0].total;
        return {
            data: logs.map(l => ({
                id: l.id,
                idCamera: l.cameraId ?? null,
                idReplay: l.replayId ?? null,
                origem: l.origin,
                resultado: l.result,
                erroMensagem: l.errorMessage ?? null,
                criadoEm: new Date(l.createdAt).toISOString(),
            })),
            pagination: { total, totalPages: Math.ceil(total / limit), currentPage: page, limit },
        };
    });

    r.delete("/courts/:id", {
        ...docOnly, preHandler: [requireAuth, requireRole("CLI", "ADM")],
        schema: {
            tags: ["quadras"], summary: "Excluir quadra", security, params: replayParams,
            response: { 200: messageSchema, 400: errorSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema }
        },
    }, async request => {
        const { id } = parse(replayParams, request.params);
        const found = await app.pg.query(
            `SELECT ${permissao}, EXISTS(SELECT 1 FROM replay r WHERE r.id_quadra = q.id_quadra) AS has_replays
     FROM quadra q JOIN arena a ON a.id_arena = q.id_arena WHERE q.id_quadra = $1`,
            [id, request.authUser!.id]);
        if (!found.rowCount) throw new HttpError(404, "Quadra não encontrada");
        if (!found.rows[0].owner && !found.rows[0].admin) throw new HttpError(403, "Você não tem permissão para gerenciar esta quadra");
        if (found.rows[0].has_replays) throw new HttpError(409, "A quadra possui replays. Marque-a como indisponível em vez de excluir", "CONFLICT");
        // Transação: o enfileiramento dos frames e a exclusão ficam atômicos. A leitura vem antes
        // do DELETE porque camera_frame desaparece no cascade das câmeras.
        const client = await app.pg.connect();
        try {
            await client.query("BEGIN");
            const frames = await client.query(
                `SELECT f.chave_objeto, f.url_externa FROM camera_frame f JOIN camera c ON c.id_camera = f.id_camera
              WHERE c.id_quadra = $1`, [id]);
            await enqueueObjectDeletion(
                client,
                frames.rows.flatMap(row => [row.chave_objeto, managedFrameKey(row.url_externa)]),
                "camera_excluida");
            await client.query("DELETE FROM quadra WHERE id_quadra = $1", [id]);
            await client.query("COMMIT");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
        return { message: "Quadra excluída com sucesso" };
    });
}