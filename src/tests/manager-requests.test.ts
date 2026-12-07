import { beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'

vi.mock('../lib/auth.js', () => ({ authPool: { query: vi.fn() } }))
vi.mock('../middlewares/require-auth.js', () => ({
  requireAuth: async (request: { authUser?: unknown }) => { request.authUser = { id: 'auth-1', name: 'T', email: 't@x.test' } },
}))
vi.mock('../services/notifications.js', () => ({ notify: vi.fn().mockResolvedValue(true) }))

import { authPool } from '../lib/auth.js'
import { registerErrorHandler } from '../http/errors.js'
import { managementController } from '../controllers/management.controller.js'

const roleMock = vi.mocked(authPool.query)
const ADMIN = '20000000-0000-0000-0000-000000000001'
const USER = '30000000-0000-0000-0000-000000000009'

async function criarApp(codigo: 'ADM' | 'CLI' | 'USR', requestStatus = 'PENDING') {
  roleMock.mockReset()
  roleMock.mockResolvedValue({ rows: [{ codigo }] } as never)
  const app = Fastify()
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  registerErrorHandler(app)

  const clientQuery = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.includes('FROM administrador ad')) return { rowCount: 1, rows: [{ id_usuario: ADMIN }] }
    if (sql.includes('FROM manager_request') && sql.includes('FOR UPDATE'))
      return { rowCount: 1, rows: [{ id: 1, id_usuario: USER, status: requestStatus, cpf: '52998224725', cnpj: null, razao_social: 'X', logradouro: 'R', bairro: 'B', cep: '60000000', cidade: 'C', estado: 'CE' }] }
    if (sql.includes('UPDATE manager_request')) return { rowCount: 1, rows: [{ id: 1, userId: USER, status: 'APPROVED' }] }
    if (sql.includes('SELECT email FROM usuario')) return { rows: [{ email: 'u@x.test' }] }
    return { rowCount: 1, rows: [] }
  })
  const pgQuery = vi.fn().mockResolvedValue({ rows: [] })
  const release = vi.fn()
  app.decorate('pg', { query: pgQuery, connect: vi.fn().mockResolvedValue({ query: clientQuery, release }) } as any)
  await app.register(managementController)
  await app.ready()
  return { app, pgQuery, clientQuery }
}

describe('B6-21: solicitações de gestor', () => {
  beforeEach(() => vi.clearAllMocks())

  it('GET: USR e CLI recebem 403 sem consultar dados', async () => {
    for (const perfil of ['USR', 'CLI'] as const) {
      const { app, pgQuery } = await criarApp(perfil)
      expect((await app.inject('/manager-requests')).statusCode).toBe(403)
      expect(pgQuery).not.toHaveBeenCalled()
    }
  })

  it('GET: ADM lista sem filtro e filtra por status', async () => {
    const { app, pgQuery } = await criarApp('ADM')
    expect((await app.inject('/manager-requests')).statusCode).toBe(200)
    expect(pgQuery.mock.calls[0]![1]).toEqual([null])
    expect((await app.inject('/manager-requests?status=APPROVED')).statusCode).toBe(200)
    expect(pgQuery.mock.calls[1]![1]).toEqual(['APPROVED'])
  })

  it('GET: status inválido retorna 400', async () => {
    const { app } = await criarApp('ADM')
    expect((await app.inject('/manager-requests?status=XYZ')).statusCode).toBe(400)
  })

  it('PATCH: USR recebe 403', async () => {
    const { app } = await criarApp('USR')
    const res = await app.inject({ method: 'PATCH', url: '/manager-requests/1', payload: { status: 'APPROVED' } })
    expect(res.statusCode).toBe(403)
  })

  it('PATCH: aprovar cria gestor, promove USR para CLI e confirma', async () => {
    const { app, clientQuery } = await criarApp('ADM')
    const res = await app.inject({ method: 'PATCH', url: '/manager-requests/1', payload: { status: 'APPROVED' } })
    expect(res.statusCode).toBe(200)
    expect(res.json().status).toBe('APPROVED')
    const sqls = clientQuery.mock.calls.map(([s]) => s)
    expect(sqls.some(s => s.includes('INSERT INTO gestor_arena'))).toBe(true)
    const promo = clientQuery.mock.calls.find(([s]) => s.includes('UPDATE usuario SET id_perfil = 2'))
    expect(promo![1]).toEqual([USER])
    expect(sqls).toContain('COMMIT')
  })

  it('PATCH: rejeitar não cria gestor nem altera perfil', async () => {
    const { app, clientQuery } = await criarApp('ADM')
    const res = await app.inject({ method: 'PATCH', url: '/manager-requests/1', payload: { status: 'REJECTED' } })
    expect(res.statusCode).toBe(200)
    const sqls = clientQuery.mock.calls.map(([s]) => s)
    expect(sqls.some(s => s.includes('INSERT INTO gestor_arena'))).toBe(false)
    expect(sqls.some(s => s.includes('UPDATE usuario SET id_perfil'))).toBe(false)
  })

  it('PATCH: solicitação já analisada retorna 409 e não promove', async () => {
    const { app, clientQuery } = await criarApp('ADM', 'APPROVED')
    const res = await app.inject({ method: 'PATCH', url: '/manager-requests/1', payload: { status: 'APPROVED' } })
    expect(res.statusCode).toBe(409)
    expect(clientQuery.mock.calls.map(([s]) => s)).toContain('ROLLBACK')
  })

  it('PATCH: status PENDING no corpo retorna 400', async () => {
    const { app } = await criarApp('ADM')
    const res = await app.inject({ method: 'PATCH', url: '/manager-requests/1', payload: { status: 'PENDING' } })
    expect(res.statusCode).toBe(400)
  })
})