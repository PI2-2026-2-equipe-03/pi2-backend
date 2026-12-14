// Rotas usadas pelo agente local instalado em cada arena (agent-node).
// Os dados seguem em snake_case (contrato do agente); erros usam o formato padrão da API.
// O agente repete indefinidamente 409, 429 e 5xx; outros 4xx são tratados como definitivos.
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { arenaCode, HttpError, parse, uuid } from '../http/errors.js'
import { assertAgentArena, requireAgent } from '../middlewares/require-agent.js'
import type { Db } from '../repositories/errors.js'
import { registrarGravacao } from '../repositories/recording-log.repository.js'
import { salvarMetadados } from '../repositories/replay-metadata.repository.js'
import { marcarReplayDisponivel } from '../repositories/replay.repository.js'
import { createReplay, REPLAY_INTERVAL_SECONDS, type CreatedReplay } from '../services/replay-creation.js'
import { enqueueObjectDeletion, managedFrameKey } from '../services/object-deletion.js'
import { frameObjectKey, replayObjectKeys, storage, uploadUrlTtlSeconds } from '../services/storage.js'

const CLOCK_SKEW_MS = 5 * 60_000
const RETENTION_MS = 168 * 3600_000
// O frame manual enviado pelo administrador fica visível por 24 h antes de o agente retomar.
const MANUAL_FRAME_HOLD_HOURS = 24
const hidden = { schema: { hide: true } }

const idParams = z.object({ id: uuid })
const configParams = z.object({ code: arenaCode })
const createSchema = z.object({
  id_quadra: uuid,
  pressed_at: z.iso.datetime({ offset: true, error: 'Informe pressed_at em ISO 8601' }),
})
const frameCompleteSchema = z.object({
  largura: z.number().int().min(1).max(32767),
  altura: z.number().int().min(1).max(32767),
  capturado_em: z.iso.datetime({ offset: true, error: 'Informe capturado_em em ISO 8601' }),
})
// versao null = o agente está usando o padrão herdado do config.json.
const appliedSchema = z.object({ versao: z.number().int().min(1).nullable() })
// Duração real do vídeo em segundos (1 a 120, arredondada); ausente mantém 30 (agentes antigos).
const completeSchema = z.object({
  duracao_segundos: z.number().transform(Math.round).pipe(z.number().int().min(1).max(120)).optional(),
}).nullish()
const discardSchema = z.object({ reason: z.string().trim().min(1).max(500).optional() }).nullish()

const AGENT_REPLAY_FIELDS = `r.id_replay, r.id_quadra, r.arquivo_url, r.data_geracao::text AS data_geracao,
  r.hora_geracao, r.status, r.criado_em, r.expira_em`

const toAgentReplay = (r: CreatedReplay) => ({
  id_replay: r.id, id_quadra: r.courtId, arquivo_url: r.downloadUrl, data_geracao: r.recordingDate,
  hora_geracao: r.recordingTime, status: r.status, criado_em: r.createdAt, expira_em: r.expiresAt,
})

type AgentReplay = {
  id: string; courtId: string; arenaId: string; status: string; recordingDate: string; expired: boolean
}

// Carrega o replay e confere se ele pertence à arena do agente.
async function loadReplay(db: Db, request: FastifyRequest, id: string): Promise<AgentReplay> {
  const { rows } = await db.query(
    `SELECT r.id_replay AS id, r.id_quadra AS "courtId", q.id_arena AS "arenaId", r.status,
            r.data_geracao::text AS "recordingDate", r.expira_em <= now() AS expired
       FROM replay r JOIN quadra q ON q.id_quadra = r.id_quadra
      WHERE r.id_replay = $1`,
    [id],
  )
  if (!rows[0]) throw new HttpError(404, 'Replay não encontrado', 'NOT_FOUND')
  assertAgentArena(request, rows[0].arenaId)
  return rows[0]
}

async function agentReplayRow(db: Db, id: string) {
  const { rows } = await db.query(`SELECT ${AGENT_REPLAY_FIELDS} FROM replay r WHERE r.id_replay = $1`, [id])
  return rows[0]
}

// Carrega a câmera e confere se ela pertence à arena do agente.
async function loadCamera(db: Db, request: FastifyRequest, id: string) {
  const { rows } = await db.query(
    `SELECT c.id_camera AS id, q.id_arena AS "arenaId" FROM camera c JOIN quadra q ON q.id_quadra = c.id_quadra
      WHERE c.id_camera = $1`,
    [id],
  )
  if (!rows[0]) throw new HttpError(404, 'Câmera não encontrada', 'NOT_FOUND')
  assertAgentArena(request, rows[0].arenaId)
  return rows[0] as { id: string; arenaId: string }
}

async function activeCameraId(db: Db, courtId: string): Promise<string | null> {
  const { rows } = await db.query(
    `SELECT id_camera FROM camera WHERE id_quadra = $1 AND status = 'ativa' ORDER BY identificador LIMIT 1`,
    [courtId],
  )
  return rows[0]?.id_camera ?? null
}

function ensureStorage() {
  if (!storage.isConfigured()) throw new HttpError(503, 'Armazenamento não configurado no servidor', 'STORAGE_UNAVAILABLE')
}

const keysOf = (r: AgentReplay) =>
  replayObjectKeys({ arenaId: r.arenaId, courtId: r.courtId, recordingDate: r.recordingDate, replayId: r.id })

export async function agentController(app: FastifyInstance) {
  app.addHook('preHandler', requireAgent)

  // Quadras disponíveis da arena com a câmera ativa (identificador = canal do DVR), a composição dela
  // (null = herda o config.json do agente) e os patrocinadores de cada quadra.
  // A arena é identificada pelo código (ARENA-XXXX); o UUID fica restrito às junções internas.
  app.get('/agent/arenas/:code/config', hidden, async request => {
    const { code } = parse(configParams, request.params)
    const arena = await app.pg.query('SELECT id_arena, codigo_arena, nome FROM arena WHERE codigo_arena = $1', [code])
    const arenaId: string = arena.rows[0]?.id_arena ?? ''
    // Código inexistente ou de outra arena: 403, sem revelar se o código existe.
    assertAgentArena(request, arenaId)
    const { rows } = await app.pg.query(
      `SELECT q.id_quadra, q.nome, c.id_camera, c.identificador, ps.patrocinadores,
              cc.id_camera IS NOT NULL AS tem_composicao, cc.versao, cc.proporcao, cc.recorte_x::float8 AS recorte_x,
              cc.recorte_y::float8 AS recorte_y, cc.recorte_zoom::float8 AS recorte_zoom, cc.posicao_video, cc.arte_fundo
         FROM quadra q
         LEFT JOIN LATERAL (
           SELECT id_camera, identificador FROM camera
            WHERE id_quadra = q.id_quadra AND status = 'ativa'
            ORDER BY identificador LIMIT 1
         ) c ON true
         -- Composição da câmera ativa (a mesma escolhida acima); sem linha, o agente herda o config.json.
         LEFT JOIN camera_composicao cc ON cc.id_camera = c.id_camera
         -- Patrocinadores vinculados à quadra: o agente aplica os logos como marca d'água no replay.
         CROSS JOIN LATERAL (
           SELECT COALESCE(json_agg(json_build_object(
                    'id_patrocinador', p.id_patrocinador, 'nome', p.nome, 'foto_url', p.foto_url,
                    'duracao', p.duracao, 'escala', p.escala::float8
                  ) ORDER BY p.nome, p.id_patrocinador), '[]') AS patrocinadores
             FROM quadra_patrocinador qp
             JOIN patrocinador p ON p.id_patrocinador = qp.id_patrocinador
            WHERE qp.id_quadra = q.id_quadra
         ) ps
        WHERE q.id_arena = $1 AND q.disponivel
        ORDER BY q.nome`,
      [arenaId],
    )
    return {
      arena: arena.rows[0],
      quadras: rows.map(row => ({
        id_quadra: row.id_quadra,
        nome: row.nome,
        camera: row.id_camera ? {
          id_camera: row.id_camera,
          identificador: row.identificador,
          composicao: row.tem_composicao ? {
            versao: row.versao,
            proporcao: row.proporcao,
            recorte: { x: row.recorte_x, y: row.recorte_y, zoom: row.recorte_zoom },
            posicao_video: row.posicao_video,
            arte_fundo: row.arte_fundo,
          } : null,
        } : null,
        patrocinadores: row.patrocinadores,
      })),
    }
  })

  // Cria o replay pendente com o horário do clique, aplicando as mesmas regras do app.
  app.post('/agent/replays', hidden, async (request, reply) => {
    const body = parse(createSchema, request.body)
    const pressedAt = new Date(body.pressed_at)
    if (pressedAt.getTime() > Date.now() + CLOCK_SKEW_MS) {
      throw new HttpError(422, 'Horário do clique (pressed_at) no futuro; confira o relógio do PC da arena', 'INVALID_PRESSED_AT')
    }
    if (pressedAt.getTime() <= Date.now() - RETENTION_MS) {
      throw new HttpError(422, 'Clique mais antigo que o prazo de retenção (168 h)', 'INVALID_PRESSED_AT')
    }

    const arenaId = request.agent!.arenaId
    const result = await createReplay(app.pg, {
      courtId: body.id_quadra,
      pressedAt,
      canAccess: court => court.arenaId === arenaId,
    })
    if (!result.ok) {
      switch (result.reason) {
        case 'court_not_found': throw new HttpError(404, 'Quadra não encontrada', 'NOT_FOUND')
        case 'forbidden': throw new HttpError(403, 'Quadra pertence a outra arena', 'FORBIDDEN')
        case 'court_unavailable': throw new HttpError(422, 'Quadra indisponível para gerar replay', 'COURT_UNAVAILABLE')
        case 'min_interval': throw new HttpError(422, `Intervalo mínimo de ${REPLAY_INTERVAL_SECONDS} segundos entre replays da quadra`, 'MIN_INTERVAL')
      }
    }
    return reply.code(result.created ? 201 : 200).send(toAgentReplay(result.replay))
  })

  // URLs PUT pré-assinadas: o agente envia o vídeo e a miniatura direto ao R2.
  app.post('/agent/replays/:id/upload-urls', hidden, async request => {
    const { id } = parse(idParams, request.params)
    const replay = await loadReplay(app.pg, request, id)
    if (replay.status !== 'pendente') throw new HttpError(409, `Replay já está '${replay.status}'`, 'CONFLICT')
    if (replay.expired) throw new HttpError(409, 'Replay expirado', 'CONFLICT')
    ensureStorage()
    const keys = keysOf(replay)
    const [video, thumb] = await Promise.all([
      storage.presignPut(keys.video, 'video/mp4'),
      storage.presignPut(keys.thumb, 'image/jpeg'),
    ])
    return {
      expira_em_segundos: uploadUrlTtlSeconds(),
      video: { key: keys.video, ...video },
      thumb: { key: keys.thumb, ...thumb },
    }
  })

  // Confere o vídeo no R2 e publica o replay. Idempotente para replays já disponíveis.
  app.post('/agent/replays/:id/complete', hidden, async request => {
    const { id } = parse(idParams, request.params)
    const body = parse(completeSchema, request.body)
    const replay = await loadReplay(app.pg, request, id)
    if (replay.status === 'disponivel') return agentReplayRow(app.pg, id)
    if (replay.status !== 'pendente') throw new HttpError(409, `Replay já está '${replay.status}'`, 'CONFLICT')
    if (replay.expired) throw new HttpError(409, 'Replay expirado', 'CONFLICT')
    ensureStorage()

    const keys = keysOf(replay)
    const video = await storage.exists(keys.video)
    if (!video.ok || !video.size) throw new HttpError(409, 'Vídeo ainda não está no armazenamento', 'CONFLICT')

    const client = await app.pg.connect()
    try {
      await client.query('BEGIN')
      const updated = await marcarReplayDisponivel(client, id, keys.video, body?.duracao_segundos)
      if (!updated) throw new HttpError(409, 'Replay não está mais pendente', 'CONFLICT')
      const cameraId = await activeCameraId(client, replay.courtId)
      await salvarMetadados(client, { replayId: id, cameraId, sizeBytes: video.size, format: 'mp4' })
      await registrarGravacao(client, { courtId: replay.courtId, cameraId, replayId: id, origin: 'botoeira', result: 'sucesso' })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    return agentReplayRow(app.pg, id)
  })

  // Descarta o replay pendente quando o recorte falha no agente e registra a falha.
  app.delete('/agent/replays/:id', hidden, async (request, reply) => {
    const { id } = parse(idParams, request.params)
    const body = parse(discardSchema, request.body)
    const replay = await loadReplay(app.pg, request, id)
    if (replay.status !== 'pendente') throw new HttpError(404, 'Replay pendente não encontrado', 'NOT_FOUND')

    const client = await app.pg.connect()
    try {
      await client.query('BEGIN')
      const discarded = await client.query(
        `UPDATE replay SET status = 'excluido' WHERE id_replay = $1 AND status = 'pendente'`, [id])
      if (!discarded.rowCount) throw new HttpError(404, 'Replay pendente não encontrado', 'NOT_FOUND')
      const cameraId = await activeCameraId(client, replay.courtId)
      await registrarGravacao(client, {
        courtId: replay.courtId, cameraId, replayId: id, origin: 'botoeira', result: 'falha',
        errorMessage: body?.reason ?? 'Falha no recorte informada pelo agente',
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    return reply.code(204).send()
  })

  // URL PUT pré-assinada para o frame de referência da câmera (JPG, sobrescrito a cada captura).
  app.post('/agent/cameras/:id/frame-upload-url', hidden, async request => {
    const { id } = parse(idParams, request.params)
    const camera = await loadCamera(app.pg, request, id)
    ensureStorage()
    const key = frameObjectKey(camera.arenaId, camera.id)
    return { expira_em_segundos: uploadUrlTtlSeconds(), key, ...(await storage.presignPut(key, 'image/jpeg')) }
  })

  // Confere o frame no storage e o registra como o frame mais recente da câmera (vale o último, agente ou manual).
  // Um frame manual com menos de 24 h é preservado: o administrador enviou à mão para ver algo agora.
  app.post('/agent/cameras/:id/frame/complete', hidden, async request => {
    const { id } = parse(idParams, request.params)
    const body = parse(frameCompleteSchema, request.body)
    const camera = await loadCamera(app.pg, request, id)
    ensureStorage()
    const capturedAt = new Date(body.capturado_em)
    if (capturedAt.getTime() > Date.now() + CLOCK_SKEW_MS) {
      throw new HttpError(422, 'Horário da captura (capturado_em) no futuro; confira o relógio do PC da arena', 'INVALID_CAPTURED_AT')
    }
    const key = frameObjectKey(camera.arenaId, camera.id)
    const object = await storage.exists(key)
    if (!object.ok || !object.size) throw new HttpError(409, 'Frame ainda não está no armazenamento', 'CONFLICT')

    const client = await app.pg.connect()
    try {
      await client.query('BEGIN')
      const current = (await client.query(
        'SELECT url_externa, origem, capturado_em FROM camera_frame WHERE id_camera = $1 FOR UPDATE', [id])).rows[0]
      const manualRecent = current?.origem === 'manual' && current.url_externa
        && Date.now() - new Date(current.capturado_em).getTime() < MANUAL_FRAME_HOLD_HOURS * 3_600_000
      if (manualRecent) {
        // Não atualiza a linha: o objeto frames/...jpg gravado pelo agente fica no bucket,
        // porque a chave é fixa e não acumula.
        await client.query('COMMIT')
        return { capturado_em: capturedAt.toISOString(), ignorado: true, motivo: 'frame_manual_recente' }
      }
      await enqueueObjectDeletion(
        client,
        // Só o frame manual deixa objeto no bucket ao ser substituído; o do agente é sobrescrito no ciclo seguinte.
        current?.origem === 'manual' ? [managedFrameKey(current.url_externa)] : [],
        'frame_manual_substituido')
      await client.query(
        `INSERT INTO camera_frame (id_camera, chave_objeto, url_externa, origem, largura, altura, capturado_em)
         VALUES ($1, $2, NULL, 'agente', $3, $4, $5)
         ON CONFLICT (id_camera) DO UPDATE SET chave_objeto = EXCLUDED.chave_objeto, url_externa = NULL, origem = 'agente',
                largura = EXCLUDED.largura, altura = EXCLUDED.altura, capturado_em = EXCLUDED.capturado_em`,
        [id, key, body.largura, body.altura, capturedAt],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    return { capturado_em: capturedAt.toISOString() }
  })

  // O agente confirma a versão da composição que está usando; o front compara com a versão salva.
  app.post('/agent/cameras/:id/composition/applied', hidden, async request => {
    const { id } = parse(idParams, request.params)
    const { versao } = parse(appliedSchema, request.body)
    await loadCamera(app.pg, request, id)
    // Versão menor que a atual é aceita (leitura antiga); maior (ou sem composição) é 422. Uma só instrução decide.
    const result = versao === null
      ? await app.pg.query(
        `UPDATE camera_composicao SET versao_aplicada = NULL, aplicada_em = NULL WHERE id_camera = $1`, [id])
      : await app.pg.query(
        `UPDATE camera_composicao SET versao_aplicada = $2, aplicada_em = now() WHERE id_camera = $1 AND versao >= $2`, [id, versao])
    if (versao !== null && !result.rowCount) {
      throw new HttpError(422, 'Versão maior que a atual da composição (ou a câmera não tem composição)', 'INVALID_VERSION')
    }
    return { versao }
  })
}
