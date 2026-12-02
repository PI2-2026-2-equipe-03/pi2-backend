import { describe, it, expect, vi } from 'vitest'
import Fastify from 'fastify'
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'
import { replaysController } from '../controllers/replays.controller.js'
import { registerErrorHandler } from '../http/errors.js'
import { REPLAY_RECORDED_AT } from '../services/replay-creation.js'

vi.mock('../middlewares/require-auth.js', () => ({
  requireAuth: async (request: { authUser?: unknown }) => { request.authUser = { id: 'auth-1' } },
}))
vi.mock('../middlewares/require-role.js', () => ({ requireRole: () => async () => {} }))

const ID = '61000000-0000-0000-0000-000000000003'
const COURT = '41000000-0000-0000-0000-000000000001'
// 10:00 em America/Fortaleza (UTC-3) = 13:00Z
const recordedAt = new Date('2026-11-29T13:00:00.000Z')

const listRow = {
  id: ID, courtId: COURT, fileUrl: 'https://example.com/a.mp4', downloadUrl: 'https://example.com/a.mp4',
  recordingDate: '2026-11-29', recordingTime: '10:00:00', status: 'disponivel',
  createdAt: new Date('2026-12-01T18:30:00.000Z'), expiresAt: new Date('2026-12-06T18:30:00.000Z'),
  duration: 30, sponsors: [], recordedAt, courtName: 'Quadra A', arenaName: 'Arena', city: 'Crateús', total: '1',
}
const detailRow = {
  id: ID, courtId: COURT, courtName: 'Quadra A', city: 'Crateús', recordedAt, duration: 30,
  videoUrl: 'https://example.com/a.mp4', expiresAt: new Date('2026-12-06T18:30:00.000Z'),
}

describe('recordedAt em GET /replays e GET /replays/:id', () => {
  it('é idêntico nas duas rotas e usa a mesma expressão SQL', async () => {
    const app = Fastify()
    app.setValidatorCompiler(validatorCompiler)
    app.setSerializerCompiler(serializerCompiler)
    registerErrorHandler(app)
    const query = vi.fn(async (sql: string) =>
      sql.includes('COUNT(*) OVER()') ? { rowCount: 1, rows: [listRow] } : { rowCount: 1, rows: [detailRow] })
    app.decorate('pg', { query } as never)
    await app.register(replaysController)
    await app.ready()

    try {
      const list = await app.inject('/replays')
      const detail = await app.inject(`/replays/${ID}`)

      expect(list.statusCode).toBe(200)
      expect(detail.statusCode).toBe(200)
      expect(list.json().data[0].recordedAt).toBe('2026-11-29T13:00:00.000Z')
      expect(list.json().data[0].recordedAt).toBe(detail.json().data.recordedAt)
      for (const [sql] of query.mock.calls) expect(sql).toContain(REPLAY_RECORDED_AT)
    } finally {
      await app.close()
    }
  })
})