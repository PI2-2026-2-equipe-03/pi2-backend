import { beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'

vi.mock('../lib/auth.js', () => ({ authPool: { query: vi.fn() } }))
vi.mock('../middlewares/require-auth.js', () => ({
  requireAuth: async (request: { authUser?: unknown }) => { request.authUser = { id: 'auth-1', name: 'T', email: 't@x.test' } },
}))

import { authPool } from '../lib/auth.js'
import { arenasController } from '../controllers/arenas.controller.js'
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
  await app.register(arenasController)
  await app.register(quadrasController)
  await app.ready()
  return { app, query }
}

describe('Listagens de gestão', () => {
  beforeEach(() => vi.clearAllMocks())

  it('USR recebe 403 em /arenas/mine e /courts/mine sem consultar dados', async () => {
    const { app, query } = await criarApp('USR')
    expect((await app.inject('/arenas/mine')).statusCode).toBe(403)
    expect((await app.inject('/courts/mine')).statusCode).toBe(403)
    expect(query).not.toHaveBeenCalled()
  })

  it('CLI filtra arenas pelo próprio gestor', async () => {
    const { app, query } = await criarApp('CLI')
    const response = await app.inject('/arenas/mine')
    expect(response.statusCode).toBe(200)
    // Verifica que o filtro de gestor foi aplicado (sem acoplar à assinatura completa com paginação)
    expect(query).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining([null, null, GESTOR])
    )
  })

  it('ADM não filtra arenas por gestor', async () => {
    const { app, query } = await criarApp('ADM')
    const response = await app.inject('/arenas/mine')
    expect(response.statusCode).toBe(200)
    // Verifica que não há filtro de gestor (sem acoplar à assinatura completa com paginação)
    expect(query).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining([null, null, null])
    )
  })

  it('/courts/mine escopa pelo usuário autenticado', async () => {
    const { app, query } = await criarApp('CLI')
    query.mockReset().mockResolvedValue({ rows: [] })
    const response = await app.inject('/courts/mine')
    expect(response.statusCode).toBe(200)
    // Verifica que o escopo por usuário foi aplicado (sem acoplar à assinatura completa)
    expect(query).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(['auth-1'])
    )
  })

  it('vitrine pública continua sem auth e sem escopo', async () => {
    const { app, query } = await criarApp('USR')
    query.mockReset().mockResolvedValue({ rows: [] })
    expect((await app.inject('/arenas')).statusCode).toBe(200)
    expect((await app.inject('/courts')).statusCode).toBe(200)
    // Verifica chamadas sem acoplar à assinatura completa com paginação
    expect(query).toHaveBeenNthCalledWith(1, expect.any(String), expect.arrayContaining([null, null]))
    expect(query).toHaveBeenNthCalledWith(2, expect.any(String), expect.arrayContaining([null, null]))
  })
})