import { beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'

vi.mock('../lib/auth.js', () => ({ authPool: { query: vi.fn() } }))
vi.mock('../middlewares/require-auth.js', () => ({
  requireAuth: async (request: { authUser?: unknown }) => { request.authUser = { id: 'auth-1', name: 'T', email: 't@x.test' } },
}))

import { authPool } from '../lib/auth.js'
import { managementController } from '../controllers/management.controller.js'
import { quadrasController } from '../controllers/quadras.controller.js'

const roleMock = vi.mocked(authPool.query)
const GESTOR = '10000000-0000-0000-0000-000000000001'

async function criarApp(codigo: 'ADM' | 'CLI' | 'USR') {
  roleMock.mockReset()
  roleMock.mockResolvedValue({ rows: [{ codigo }] } as never)
  const app = Fastify()
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  const query = vi.fn()
    .mockResolvedValueOnce({ rows: [{ id: GESTOR, codigo }] }) // quemSou
    .mockResolvedValue({ rows: [{ total: 0 }] })
  app.decorate('pg', { query } as any)
  await app.register(managementController)
  await app.register(quadrasController)
  await app.ready()
  return { app, query }
}

describe('F7-03: Paridade front-back - novas rotas', () => {
  beforeEach(() => vi.clearAllMocks())

  describe('GET /managers', () => {
    it('USR recebe 403 sem consultar dados', async () => {
      const { app, query } = await criarApp('USR')
      expect((await app.inject('/managers')).statusCode).toBe(403)
      expect(query).not.toHaveBeenCalled()
    })

    it('CLI recebe 403 sem consultar dados', async () => {
      const { app, query } = await criarApp('CLI')
      expect((await app.inject('/managers')).statusCode).toBe(403)
      expect(query).not.toHaveBeenCalled()
    })

    it('ADM lista gestores com paginação e busca', async () => {
      const { app, query } = await criarApp('ADM')
      query.mockReset()
        .mockResolvedValueOnce({ rows: [{ id: GESTOR, codigo: 'ADM' }] }) // quemSou
        .mockResolvedValueOnce({
          rows: [
            { id: '11111111-1111-1111-1111-111111111111', name: 'Gestor Um', email: 'g1@test.com' },
            { id: '22222222-2222-2222-2222-222222222222', name: 'Gestor Dois', email: 'g2@test.com' },
          ],
        })
        .mockResolvedValueOnce({ rows: [{ total: 2 }] })
      const res = await app.inject('/managers?page=1&limit=10&q=gestor')
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.data).toHaveLength(2)
      expect(body.pagination.total).toBe(2)
      expect(body.pagination.currentPage).toBe(1)
      expect(body.pagination.limit).toBe(10)
      expect(query).toHaveBeenCalledWith(expect.stringContaining('ILIKE'), expect.arrayContaining(['%gestor%']))
    })
  })

  describe('GET /courts/:id/recording-logs', () => {
    const COURT_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

    it('USR recebe 403', async () => {
      const { app } = await criarApp('USR')
      expect((await app.inject(`/courts/${COURT_ID}/recording-logs`)).statusCode).toBe(403)
    })

    it('CLI recebe 403 se não for owner da quadra', async () => {
      const { app, query } = await criarApp('CLI')
      query.mockReset()
        .mockResolvedValueOnce({ rows: [{ id: GESTOR, codigo: 'CLI' }] }) // quemSou
        .mockResolvedValueOnce({ rows: [] }) // permissao: não é owner nem admin
      expect((await app.inject(`/courts/${COURT_ID}/recording-logs`)).statusCode).toBe(403)
    })

    it('CLI owner lista logs com paginação e filtro resultado', async () => {
      const { app, query } = await criarApp('CLI')
      query.mockReset()
        .mockResolvedValueOnce({ rows: [{ id: GESTOR, codigo: 'CLI' }] }) // quemSou
        .mockResolvedValueOnce({ rows: [{ owner: true, admin: false }] }) // permissao
        .mockResolvedValueOnce({
          rows: [
            { id: '1', courtId: COURT_ID, cameraId: null, replayId: null, origin: 'botoeira', result: 'sucesso', errorMessage: null, createdAt: new Date().toISOString() },
            { id: '2', courtId: COURT_ID, cameraId: null, replayId: null, origin: 'api', result: 'falha', errorMessage: 'Erro de conexão', createdAt: new Date().toISOString() },
          ],
        })
        .mockResolvedValueOnce({ rows: [{ total: 2 }] })
      const res = await app.inject(`/courts/${COURT_ID}/recording-logs?page=1&limit=10&resultado=sucesso`)
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.data).toHaveLength(2)
      expect(body.pagination.total).toBe(2)
      expect(query).toHaveBeenCalledWith(expect.stringContaining('gravacao_log'), expect.arrayContaining([COURT_ID, 'sucesso', 10, 0]))
    })

    it('ADM lista logs de qualquer quadra', async () => {
      const { app, query } = await criarApp('ADM')
      query.mockReset()
        .mockResolvedValueOnce({ rows: [{ id: GESTOR, codigo: 'ADM' }] }) // quemSou
        .mockResolvedValueOnce({ rows: [{ owner: false, admin: true }] }) // permissao
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ total: 0 }] })
      const res = await app.inject(`/courts/${COURT_ID}/recording-logs`)
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.data).toHaveLength(0)
    })

    it('Retorna 404 se quadra não existe', async () => {
      const { app, query } = await criarApp('ADM')
      query.mockReset()
        .mockResolvedValueOnce({ rows: [{ id: GESTOR, codigo: 'ADM' }] }) // quemSou
        .mockResolvedValueOnce({ rows: [] }) // permissao: quadra não encontrada
      expect((await app.inject(`/courts/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/recording-logs`)).statusCode).toBe(404)
    })
  })
})