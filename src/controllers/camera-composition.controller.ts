// Composição do replay por câmera e frame de referência (issue #99). Só o administrador edita:
// o gestor (CLI) e o usuário recebem 403, ao contrário das demais rotas de câmera.
// Sem linha em camera_composicao a câmera herda o padrão do agente (inherited: true).
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { HttpError, parse, replayParams } from "../http/errors.js";
import type { Db } from "../repositories/errors.js";
import { docOnly } from "../schemas/doc-only.js";
import { requireAuth } from "../middlewares/require-auth.js";
import { requireRole } from "../middlewares/require-role.js";
import {
    data, errorSchema, messageSchema, cameraCompositionSchema, cameraCompositionBodySchema, cameraFrameBodySchema,
} from "../schemas/api.js";
import { enqueueObjectDeletion, managedFrameKey } from "../services/object-deletion.js";
import { toMediaUrl } from "../services/storage.js";

const security: { [key: string]: string[] }[] = [{ bearerAuth: [] }, { cookieAuth: [] }];
const pre = { preHandler: [requireAuth, requireRole("ADM")] };
const erros = { 400: errorSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema };

// Contrato público em inglês; banco e agente falam português.
const POSITION_TO_DB = { center: "centro", high: "alto" } as const;
const POSITION_FROM_DB = { centro: "center", alto: "high" } as const;
const DEFAULTS = { aspectRatio: "9:16", x: 0.5, y: 0.5, zoom: 1, videoPosition: "center", background: "ondas" } as const;

const iso = (value: Date | string) => new Date(value).toISOString();
const isoOrNull = (value: Date | string | null) => (value ? iso(value) : null);

export async function loadComposition(db: Db, cameraId: string) {
    const { rows } = await db.query(
        `SELECT c.id_camera AS "cameraId",
                cc.id_camera IS NULL AS inherited, cc.proporcao, cc.recorte_x::float8 AS x, cc.recorte_y::float8 AS y,
                cc.recorte_zoom::float8 AS zoom, cc.posicao_video, cc.arte_fundo, cc.versao, cc.atualizado_em,
                u.id_usuario AS "updatedById", u.nome AS "updatedByName", cc.versao_aplicada, cc.aplicada_em,
                f.origem, f.chave_objeto, f.url_externa, f.largura, f.altura, f.capturado_em,
                (SELECT max(ag.ultimo_contato_em) FROM agente ag WHERE ag.id_arena = q.id_arena AND ag.ativo) AS "agentLastSeenAt"
           FROM camera c
           JOIN quadra q ON q.id_quadra = c.id_quadra
           LEFT JOIN camera_composicao cc ON cc.id_camera = c.id_camera
           LEFT JOIN usuario u ON u.id_usuario = cc.atualizado_por
           LEFT JOIN camera_frame f ON f.id_camera = c.id_camera
          WHERE c.id_camera = $1`,
        [cameraId],
    );
    const row = rows[0];
    if (!row) throw new HttpError(404, "Câmera não encontrada", "NOT_FOUND");
    const frame = row.origem && {
        // Frame do agente fica no bucket privado (URL GET assinada); o manual já é uma URL pública.
        url: row.chave_objeto ? await toMediaUrl(row.chave_objeto) : row.url_externa,
        source: row.origem === "agente" ? "agent" : "manual",
        width: row.largura, height: row.altura, capturedAt: iso(row.capturado_em),
    };
    return {
        cameraId: row.cameraId,
        inherited: row.inherited,
        aspectRatio: row.proporcao ?? DEFAULTS.aspectRatio,
        crop: { x: row.x ?? DEFAULTS.x, y: row.y ?? DEFAULTS.y, zoom: row.zoom ?? DEFAULTS.zoom },
        videoPosition: row.posicao_video ? POSITION_FROM_DB[row.posicao_video as keyof typeof POSITION_FROM_DB] : DEFAULTS.videoPosition,
        background: row.arte_fundo ?? DEFAULTS.background,
        version: row.versao ?? null,
        updatedAt: isoOrNull(row.atualizado_em),
        updatedBy: row.updatedById ? { id: row.updatedById, name: row.updatedByName } : null,
        applied: row.versao_aplicada == null ? null : { version: row.versao_aplicada, at: iso(row.aplicada_em) },
        frame: frame || null,
        agentLastSeenAt: isoOrNull(row.agentLastSeenAt),
    };
}

export async function cameraCompositionController(app: FastifyInstance) {
    const r = app.withTypeProvider<ZodTypeProvider>();

    async function ensureCamera(id: string) {
        const found = await app.pg.query("SELECT 1 FROM camera WHERE id_camera = $1", [id]);
        if (!found.rowCount) throw new HttpError(404, "Câmera não encontrada", "NOT_FOUND");
    }

    r.get("/cameras/:id/composition", {
        ...docOnly, ...pre,
        schema: { tags: ["cameras"], summary: "Consultar a composição do replay da câmera", security, params: replayParams,
            response: { 200: data(cameraCompositionSchema), ...erros } },
    }, async request => {
        const { id } = parse(replayParams, request.params);
        return { data: await loadComposition(app.pg, id) };
    });

    r.put("/cameras/:id/composition", {
        ...docOnly, ...pre,
        schema: { tags: ["cameras"], summary: "Substituir a composição do replay da câmera (trava otimista por expectedVersion)",
            security, params: replayParams, body: cameraCompositionBodySchema,
            response: { 200: data(cameraCompositionSchema), ...erros, 409: errorSchema } },
    }, async request => {
        const { id } = parse(replayParams, request.params);
        const body = parse(cameraCompositionBodySchema, request.body);
        await ensureCamera(id);
        const values = [id, body.aspectRatio, body.crop.x, body.crop.y, body.crop.zoom,
            POSITION_TO_DB[body.videoPosition], body.background, request.authUser!.id];
        const author = "(SELECT id_usuario FROM usuario_auth WHERE id_auth = $8)";
        // Uma única instrução decide o conflito: sem "ler e depois gravar".
        const written = body.expectedVersion === null
            ? await app.pg.query(
                `INSERT INTO camera_composicao (id_camera, proporcao, recorte_x, recorte_y, recorte_zoom, posicao_video, arte_fundo, atualizado_por)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, ${author})
                 ON CONFLICT (id_camera) DO NOTHING`, values)
            : await app.pg.query(
                `UPDATE camera_composicao SET proporcao = $2, recorte_x = $3, recorte_y = $4, recorte_zoom = $5,
                        posicao_video = $6, arte_fundo = $7, atualizado_por = ${author}, atualizado_em = now(), versao = versao + 1
                  WHERE id_camera = $1 AND versao = $9`, [...values, body.expectedVersion]);
        if (!written.rowCount) {
            throw new HttpError(409, "A composição foi alterada por outra pessoa. Recarregue antes de salvar", "VERSION_CONFLICT");
        }
        return { data: await loadComposition(app.pg, id) };
    });

    r.delete("/cameras/:id/composition", {
        ...docOnly, ...pre,
        schema: { tags: ["cameras"], summary: "Remover a composição: a câmera volta a herdar o padrão do agente", security,
            params: replayParams, response: { 200: messageSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema } },
    }, async request => {
        const { id } = parse(replayParams, request.params);
        await ensureCamera(id);
        await app.pg.query("DELETE FROM camera_composicao WHERE id_camera = $1", [id]);
        return { message: "Composição removida; a câmera volta a herdar o padrão do agente" };
    });

    r.put("/cameras/:id/frame", {
        ...docOnly, ...pre,
        schema: { tags: ["cameras"], summary: "Registrar o frame de referência enviado manualmente (URL de POST /uploads)", security,
            params: replayParams, body: cameraFrameBodySchema, response: { 200: data(cameraCompositionSchema), ...erros } },
    }, async request => {
        const { id } = parse(replayParams, request.params);
        const body = parse(cameraFrameBodySchema, request.body);
        await ensureCamera(id);
        // Transação: trava a linha atual com FOR UPDATE e enfileira o objeto do frame manual
        // substituído antes do upsert (o DELETE do cascade não se aplica aqui).
        const client = await app.pg.connect();
        try {
            await client.query("BEGIN");
            const current = await client.query(
                "SELECT url_externa, origem FROM camera_frame WHERE id_camera = $1 FOR UPDATE", [id]);
            const previous = current.rows[0];
            await enqueueObjectDeletion(
                client,
                // Vale o último: só o frame manual deixa objeto no bucket ao ser substituído;
                // o do agente é sobrescrito no ciclo seguinte (chave fixa frames/<arena>/<câmera>.jpg).
                // reenviar a mesma URL não pode apagar a imagem que continua em uso
                previous?.origem === "manual" && previous.url_externa !== body.imageUrl
                    ? [managedFrameKey(previous.url_externa)] : [],
                "frame_manual_substituido");
            await client.query(
                `INSERT INTO camera_frame (id_camera, chave_objeto, url_externa, origem, largura, altura, capturado_em)
                 VALUES ($1, NULL, $2, 'manual', $3, $4, now())
                 ON CONFLICT (id_camera) DO UPDATE SET chave_objeto = NULL, url_externa = EXCLUDED.url_externa, origem = 'manual',
                        largura = EXCLUDED.largura, altura = EXCLUDED.altura, capturado_em = EXCLUDED.capturado_em`,
                [id, body.imageUrl, body.width, body.height]);
            await client.query("COMMIT");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
        return { data: await loadComposition(app.pg, id) };
    });
}
