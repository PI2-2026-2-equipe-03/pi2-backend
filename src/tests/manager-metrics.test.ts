import { beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'

vi.mock('../lib/auth.js', () => ({ authPool: { query: vi.fn() } }))
vi.mock('../middlewares/require-auth.js', () => ({
  requireAuth: async (request: { authUser?: unknown }) => { request.authUser = { id: 'auth-1', name: 'T', email: 't@x.test' } },
}))

import { authPool } from '../lib/auth.js'
import { managementController } from '../controllers/management.controller.js'

const roleMock = vi.mocked(authPool.query)
const GESTOR = '10000000-0000-0000-0000-000000000001'
const COURT = '40000000-0000-0000-0000-000000000001'

async function criarApp(codigo: 'ADM' | 'CLI' | 'USR') {
  roleMock.mockReset()
  roleMock.mockResolvedValue({ rows: [{ codigo }] } as never)
  const app = Fastify()
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  const query = vi.fn()
  app.decorate('pg', { query } as any)
  await app.register(managementController)
  await app.ready()
  return { app, query }
}

describe('GET /manager/metrics - RBAC e isolamento', () => {
  beforeEach(() => vi.clearAllMocks())

  it('USR (atleta) recebe 403 sem consultar dados', async () => {
    const { app, query } = await criarApp('USR')
    const res = await app.inject('/manager/metrics')
    expect(res.statusCode).toBe(403)
    expect(res.json().error.code).toBe('FORBIDDEN')
    expect(query).not.toHaveBeenCalled()
  })

  it('CLI sem vínculo de gestor recebe 403', async () => {
    const { app, query } = await criarApp('CLI')
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] })
    const res = await app.inject('/manager/metrics')
    expect(res.statusCode).toBe(403)
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('CLI recebe apenas métricas filtradas pelo próprio managerId', async () => {
    const { app, query } = await criarApp('CLI')
    query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id_usuario: GESTOR }] })
      .mockResolvedValueOnce({ rows: [{ totalReplays: 3, totalSponsors: 2 }] })
      .mockResolvedValueOnce({ rows: [{ id: COURT, name: 'Quadra 1', replays: 3 }] })
      .mockResolvedValueOnce({ rows: [{ hour: '19:00', accesses: 5 }] })

    const res = await app.inject('/manager/metrics')

    expect(res.statusCode).toBe(200)
    expect(res.json().courts).toHaveLength(1)
    expect(query).toHaveBeenCalledTimes(4)
    expect(query.mock.calls[0][1]).toEqual(['auth-1'])
    for (const [sql, params] of query.mock.calls.slice(1)) {
      expect(sql).toContain('id_gestor')
      expect(params).toEqual([GESTOR])
    }
  })
})