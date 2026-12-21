
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyRequest } from 'fastify'

vi.mock('better-auth/node', () => ({
  fromNodeHeaders: vi.fn(() => new Headers()),
}))

vi.mock('../lib/auth.js', () => ({
  auth: {
    api: {
      getSession: vi.fn(),
    },
    $context: Promise.resolve({
      authCookies: { dontRememberToken: { name: 'better-auth.dont_remember' } },
    }),
  },
  authPool: {
    query: vi.fn(),
  },
}))

import { auth, authPool } from '../lib/auth.js'
import { INACTIVITY_LIMIT_MS, requireAuth } from '../middlewares/require-auth.js'

const sessionMock = vi.mocked(auth.api.getSession)
const queryMock = vi.mocked(authPool.query)

function criarReply() {
  const reply = {
    code: vi.fn(),
    send: vi.fn(),
  }

  reply.code.mockReturnValue(reply)
  reply.send.mockReturnValue(reply)

  return reply
}

describe('Middleware requireAuth', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('retorna 401 quando não existe sessão', async () => {
    sessionMock.mockResolvedValueOnce(null)

    const request = { headers: {} } as FastifyRequest
    const reply = criarReply()

    await requireAuth(request, reply as never)

    expect(reply.code).toHaveBeenCalledWith(401)
    expect(queryMock).not.toHaveBeenCalled()
  })

  it('retorna 403 quando o usuário não possui vínculo', async () => {
    sessionMock.mockResolvedValueOnce({
      session: { updatedAt: new Date(), token: 'session-token' },
      user: {
        id: 'auth-123',
        name: 'Usuario Teste',
        email: 'teste@example.com',
      },
    } as never)

    queryMock.mockResolvedValueOnce({
      rows: [],
      rowCount: 0,
    } as never)

 const request = { headers: {} } as FastifyRequest  
  const reply = criarReply()

    await requireAuth(request, reply as never)

    expect(reply.code).toHaveBeenCalledWith(403)
    expect(request.authUser).toBeUndefined()
  })

  it('permite usuário autenticado com vínculo', async () => {
    sessionMock.mockResolvedValueOnce({
      session: { updatedAt: new Date(), token: 'session-token' },
      user: {
        id: 'auth-123',
        name: 'Usuario Teste',
        email: 'teste@example.com',
      },
    } as never)

    queryMock.mockResolvedValueOnce({
      rows: [{ id_usuario: 'usuario-456' }],
      rowCount: 1,
    } as never)

    sessionMock.mockResolvedValueOnce({ response: { user: { id: 'auth-123' } }, headers: new Headers() } as never)
    const request = { headers: {} } as FastifyRequest
    const reply = criarReply()

    await requireAuth(request, reply as never)

    expect(reply.code).not.toHaveBeenCalled()

    expect(request.authUser).toEqual({
      id: 'auth-123',
      name: 'Usuario Teste',
      email: 'teste@example.com',
    })
  })

  describe('inatividade (RN-06)', () => {
    const usuario = { id: 'auth-123', name: 'Usuario Teste', email: 'teste@example.com' }
    const NAO_LEMBRAR = 'better-auth.session_token=abc; better-auth.dont_remember=true.sig'
    const LEMBRAR = 'better-auth.session_token=abc'

    function sessaoParadaHa(ms: number) {
      return { session: { id: 'sess-1', updatedAt: new Date(Date.now() - ms), token: 'session-token' }, user: usuario }
    }

    function autenticaComVinculo() {
      queryMock.mockResolvedValueOnce({ rows: [{ id_usuario: 'usuario-456' }], rowCount: 1 } as never)
      sessionMock.mockResolvedValueOnce({ response: { user: usuario }, headers: new Headers() } as never)
    }

    it('sessão lembrada não expira por inatividade', async () => {
      sessionMock.mockResolvedValueOnce(sessaoParadaHa(3 * 24 * 60 * 60_000) as never)
      autenticaComVinculo()
      const request = { headers: { cookie: LEMBRAR } } as FastifyRequest
      const reply = criarReply()

      await requireAuth(request, reply as never)

      expect(reply.code).not.toHaveBeenCalled()
      expect(request.authUser).toEqual(usuario)
      expect(queryMock).toHaveBeenCalledTimes(1) // sem escrita de atividade
    })

    it('sessão não lembrada parada há 30 min retorna 401', async () => {
      sessionMock.mockResolvedValueOnce(sessaoParadaHa(INACTIVITY_LIMIT_MS) as never)
      const request = { headers: { cookie: NAO_LEMBRAR } } as FastifyRequest
      const reply = criarReply()

      await requireAuth(request, reply as never)

      expect(reply.code).toHaveBeenCalledWith(401)
      expect(queryMock).not.toHaveBeenCalled()
    })

    it('sessão não lembrada em uso renova a atividade', async () => {
      sessionMock.mockResolvedValueOnce(sessaoParadaHa(5 * 60_000) as never)
      autenticaComVinculo()
      queryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      const request = { headers: { cookie: NAO_LEMBRAR } } as FastifyRequest
      const reply = criarReply()

      await requireAuth(request, reply as never)

      expect(reply.code).not.toHaveBeenCalled()
      expect(queryMock).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE session'), ['sess-1'])
    })

    it('não escreve atividade mais de uma vez por minuto', async () => {
      sessionMock.mockResolvedValueOnce(sessaoParadaHa(10_000) as never)
      autenticaComVinculo()
      const request = { headers: { cookie: NAO_LEMBRAR } } as FastifyRequest
      const reply = criarReply()

      await requireAuth(request, reply as never)

      expect(queryMock).toHaveBeenCalledTimes(1)
    })
  })
})
