import type { FastifyRequest, FastifyReply } from 'fastify'
import { fromNodeHeaders } from 'better-auth/node'
import { auth, authPool } from '../lib/auth.js'

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: { id: string; name: string; email: string }
  }
}

// rn-06: a session the user did not ask to keep ends after 30 min without activity.
// a remembered session ("lembrar de mim") has no idle cut: it lives SESSION_EXPIRES_IN
// and better-auth slides it forward once per SESSION_UPDATE_AGE of use.
export const INACTIVITY_LIMIT_MS = 30 * 60_000
// better-auth only touches updatedAt on its daily refresh, so activity is recorded here;
// once a minute is precise enough for a 30-minute window and spares a write per request
export const ACTIVITY_WRITE_INTERVAL_MS = 60_000

// better-auth marks "do not remember me" with its own signed cookie (and gives the
// session 1 day with no refresh). only presence matters: dropping the cookie still
// leaves the server-side 1-day expiry, and adding it only makes the session stricter
async function isRemembered(cookieHeader: string | undefined): Promise<boolean> {
  const { authCookies } = await auth.$context
  const name = authCookies.dontRememberToken.name
  return !(cookieHeader ?? '').split(';').some(part => part.trim().startsWith(`${name}=`))
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  // Verifica a atividade anterior antes de renovar para não ressuscitar sessões antigas.
  const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), query: { disableRefresh: true } })
  if (!session) {
    return reply.code(401).send({ error: { code: 'UNAUTHENTICATED', message: 'Sessão inválida ou expirada' } })
  }
  const remembered = await isRemembered(request.headers.cookie)
  const idleMs = Date.now() - new Date(session.session.updatedAt).getTime()
  if (!remembered && idleMs >= INACTIVITY_LIMIT_MS) {
    return reply.code(401).send({ error: { code: 'UNAUTHENTICATED', message: 'Sessão expirada por inatividade' } })
  }
  const vinculo = await authPool.query('SELECT id_usuario FROM usuario_auth WHERE id_auth=$1', [session.user.id])
  if (!vinculo.rowCount) return reply.code(403).send({ error: { code: 'INCOMPLETE_ACCOUNT', message: 'Cadastro do usuário incompleto' } })
  const refreshed = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), returnHeaders: true })
  if (!refreshed.response) return reply.code(401).send({ error: { code: 'UNAUTHENTICATED', message: 'Sessão inválida ou expirada' } })
  if (!remembered && idleMs >= ACTIVITY_WRITE_INTERVAL_MS) {
    await authPool.query('UPDATE session SET "updatedAt" = now() WHERE id = $1', [session.session.id])
  }
  const cookies = refreshed.headers.getSetCookie()
  if (cookies.length) reply.header('set-cookie', cookies)
  request.authUser = { id: session.user.id, name: session.user.name, email: session.user.email }
}
