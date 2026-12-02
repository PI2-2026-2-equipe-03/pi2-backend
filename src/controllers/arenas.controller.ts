import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { docOnly } from "../schemas/doc-only.js";
import { arenaSchema, arenasQuerySchema, data, paginatedData, errorSchema } from "../schemas/api.js";
import { HttpError, parse, uuid } from "../http/errors.js";
import { requireAuth } from "../middlewares/require-auth.js";
import { requireRole } from "../middlewares/require-role.js";
import { arenaCreateBodySchema, arenaUpdateBodySchema, messageSchema } from "../schemas/api.js";

const COLS = `id_arena AS id, codigo_arena AS codigo, id_gestor AS "clienteId", nome, cidade, endereco, foto_url AS "fotoUrl"`;
// O código é gerado pelo DEFAULT do banco; em colisão (improvável), o INSERT é repetido com outro código.
const CODE_CONSTRAINT = "uq_arena_codigo";
const CODE_MAX_ATTEMPTS = 5;
const security: { [key: string]: string[] }[] = [{ bearerAuth: [] }, { cookieAuth: [] }];
const paramsSchema = z.object({ id: uuid });
const fotoUrl = z.string().trim().max(500).nullable().optional();
const createSchema = z.object({
    nome: z.string().trim().min(2).max(150),
    cidade: z.string().trim().min(2).max(100),
    endereco: z.string().trim().min(2).max(255),
    fotoUrl,
    clienteId: uuid.optional(),
}).strict();
const updateSchema = z.object({
    nome: z.string().trim().min(2).max(150).optional(),
    cidade: z.string().trim().min(2).max(100).optional(),
    endereco: z.string().trim().min(2).max(255).optional(),
    fotoUrl,
}).strict().refine(b => Object.keys(b).length > 0, "Informe ao menos um campo");

async function quemSou(app: FastifyInstance, authId: string) {
    const r = await app.pg.query(
        `SELECT ua.id_usuario AS id, p.codigo FROM usuario_auth ua
     JOIN usuario u ON u.id_usuario = ua.id_usuario
     JOIN perfil p ON p.id_perfil = u.id_perfil WHERE ua.id_auth = $1`,
        [authId]
    );
    return r.rows[0] as { id: string; codigo: "ADM" | "CLI" | "USR" };
}

export async function arenasController(app: FastifyInstance) {
    const erros = { 400: errorSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema };
    const r = app.withTypeProvider<ZodTypeProvider>();

    r.get("/arenas", {
        ...docOnly,
        schema: {
            tags: ["arenas"],
            summary: "Listar arenas",
            querystring: arenasQuerySchema,
            response: {
                200: paginatedData(z.array(arenaSchema)),
                400: errorSchema,
                500: errorSchema,
            },
        },
    }, async (request, reply) => {
        const { cidade, q, page, limit } = parse(arenasQuerySchema, request.query)

        const cidadeFiltro = cidade?.trim() || null;
        const nomeFiltro = q?.trim() || null;
        const offset = (page - 1) * limit;

        try {
            const result = await app.pg.query(
                `
                    SELECT ${COLS}, COUNT(*) OVER() AS total
                    FROM arena
                    WHERE
                        ($1::text IS NULL OR cidade ILIKE '%' || $1 || '%')
                        AND
                        ($2::text IS NULL OR nome ILIKE '%' || $2 || '%')
                    ORDER BY nome ASC, id_arena ASC
                    LIMIT $3 OFFSET $4
                    `,
                [cidadeFiltro, nomeFiltro, limit, offset]
            );

            let total = Number(result.rows[0]?.total ?? 0);

            if (result.rows.length === 0) {
                const countResult = await app.pg.query(
                    `
                        SELECT COUNT(*) AS total
                        FROM arena
                        WHERE
                            ($1::text IS NULL OR cidade ILIKE '%' || $1 || '%')
                            AND
                            ($2::text IS NULL OR nome ILIKE '%' || $2 || '%')
                        `,
                    [cidadeFiltro, nomeFiltro]
                );

                total = Number(countResult.rows[0]?.total ?? 0);
            }

            const rows = result.rows.map(({ total: _total, ...arena }) => arena);

            return reply.code(200).send({
                data: rows,
                pagination: {
                    total,
                    totalPages: Math.ceil(total / limit),
                    currentPage: page,
                    limit,
                },
            });
        } catch (error) {
            request.log.error(error, "Erro ao listar arenas");
            return reply.code(500).send({
                error: { message: "Erro interno ao consultar arenas" },
            });
        }
    });

    r.get("/arenas/mine", {
        ...docOnly, preHandler: [requireAuth, requireRole("CLI", "ADM")],
        schema: {
            tags: ["arenas"], summary: "Listar arenas para gestão (ADM: todas; CLI: só as próprias)", security,
            querystring: arenasQuerySchema,
            response: { 200: paginatedData(z.array(arenaSchema)), 400: errorSchema, 401: errorSchema, 403: errorSchema },
        },
    }, async request => {
        const { cidade, q, page, limit } = parse(arenasQuerySchema, request.query);
        const me = await quemSou(app, request.authUser!.id);
        const filters = [cidade?.trim() || null, q?.trim() || null, me.codigo === "ADM" ? null : me.id];
        const where = `($1::text IS NULL OR cidade ILIKE '%' || $1 || '%') AND ($2::text IS NULL OR nome ILIKE '%' || $2 || '%')
                   AND ($3::uuid IS NULL OR id_gestor = $3)`;
        const [list, count] = await Promise.all([
            app.pg.query(`SELECT ${COLS} FROM arena WHERE ${where} ORDER BY nome, id_arena LIMIT $4 OFFSET $5`,
                [...filters, limit, (page - 1) * limit]),
            app.pg.query(`SELECT count(*)::int AS total FROM arena WHERE ${where}`, filters),
        ]);
        const total = count.rows[0].total;
        return { data: list.rows, pagination: { total, totalPages: Math.ceil(total / limit), currentPage: page, limit } };
    });

    r.get("/arenas/:id", {
        ...docOnly,
        schema: {
            tags: ["arenas"], summary: "Consultar arena", params: paramsSchema,
            response: { 200: data(arenaSchema), 400: errorSchema, 404: errorSchema }
        },
    }, async request => {
        const { id } = parse(paramsSchema, request.params);
        const result = await app.pg.query(`SELECT ${COLS} FROM arena WHERE id_arena = $1`, [id]);
        if (!result.rowCount) throw new HttpError(404, "Arena não encontrada");
        return { data: result.rows[0] };
    });

    r.post("/arenas", {
        ...docOnly, preHandler: [requireAuth, requireRole("CLI", "ADM")],
        schema: {
            tags: ["arenas"], summary: "Cadastrar arena", security, body: arenaCreateBodySchema,
            response: { 201: data(arenaSchema), ...erros }
        },
    }, async (request, reply) => {
        const body = parse(createSchema, request.body);
        const me = await quemSou(app, request.authUser!.id);
        if (me.codigo === "CLI" && body.clienteId && body.clienteId !== me.id)
            throw new HttpError(403, "Você só pode cadastrar arenas para si mesmo");
        const gestorId = me.codigo === "ADM" ? body.clienteId : me.id;
        if (!gestorId) throw new HttpError(400, "clienteId: obrigatório para administradores");
        const gestor = await app.pg.query(`SELECT 1 FROM gestor_arena WHERE id_usuario = $1`, [gestorId]);
        if (!gestor.rowCount) throw new HttpError(404, "Gestor não encontrado");
        for (let attempt = 1; ; attempt++) {
            try {
                const result = await app.pg.query(
                    `INSERT INTO arena (id_gestor, nome, cidade, endereco, foto_url)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
                    [gestorId, body.nome, body.cidade, body.endereco, body.fotoUrl ?? null]
                );
                return reply.code(201).send({ data: result.rows[0] });
            } catch (error) {
                const { code, constraint } = error as { code?: string; constraint?: string };
                const codeCollision = code === "23505" && constraint === CODE_CONSTRAINT;
                if (!codeCollision) throw error;
                if (attempt === CODE_MAX_ATTEMPTS)
                    throw new HttpError(409, "Não foi possível gerar um código único para a arena. Tente novamente", "CONFLICT");
            }
        }
    });

    r.patch("/arenas/:id", {
        ...docOnly, preHandler: [requireAuth, requireRole("CLI", "ADM")],
        schema: {
            tags: ["arenas"], summary: "Editar arena", security, params: paramsSchema,
            body: arenaUpdateBodySchema, response: { 200: data(arenaSchema), ...erros }
        },
    }, async request => {
        const { id } = parse(paramsSchema, request.params);
        const body = parse(updateSchema, request.body);
        const me = await quemSou(app, request.authUser!.id);
        const arena = await app.pg.query(`SELECT id_gestor FROM arena WHERE id_arena = $1`, [id]);
        if (!arena.rowCount) throw new HttpError(404, "Arena não encontrada");
        if (me.codigo === "CLI" && arena.rows[0].id_gestor !== me.id)
            throw new HttpError(403, "Você não tem permissão para gerenciar esta arena");
        const colunas = { nome: "nome", cidade: "cidade", endereco: "endereco", fotoUrl: "foto_url" } as const;
        const sets: string[] = [];
        const values: unknown[] = [];
        for (const [campo, coluna] of Object.entries(colunas)) {
            if (campo in body) {
                values.push(body[campo as keyof typeof body]);
                sets.push(`${coluna} = $${values.length}`);
            }
        }
        values.push(id);
        const result = await app.pg.query(
            `UPDATE arena SET ${sets.join(", ")} WHERE id_arena = $${values.length} RETURNING ${COLS}`,
            values
        );
        return { data: result.rows[0] };
    });

    r.delete("/arenas/:id", {
        ...docOnly, preHandler: [requireAuth, requireRole("CLI", "ADM")],
        schema: {
            tags: ["arenas"], summary: "Excluir arena", security, params: paramsSchema,
            response: { 200: messageSchema, ...erros }
        },
    }, async request => {
        const { id } = parse(paramsSchema, request.params);
        const me = await quemSou(app, request.authUser!.id);
        const client = await app.pg.connect();
        try {
            await client.query("BEGIN");
            const arena = await client.query(`SELECT id_gestor FROM arena WHERE id_arena = $1 FOR UPDATE`, [id]);
            if (!arena.rowCount) throw new HttpError(404, "Arena não encontrada");
            if (me.codigo === "CLI" && arena.rows[0].id_gestor !== me.id)
                throw new HttpError(403, "Você não tem permissão para gerenciar esta arena");
            const quadras = await client.query(`SELECT 1 FROM quadra WHERE id_arena = $1 LIMIT 1`, [id]);
            if (quadras.rowCount)
                throw new HttpError(409, "Arena possui quadras. Exclua as quadras antes de excluir a arena", "CONFLICT");
            await client.query(`DELETE FROM arena WHERE id_arena = $1`, [id]);
            await client.query("COMMIT");
            return { message: "Arena excluída com sucesso" };
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
    });
}