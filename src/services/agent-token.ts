import type { Pool, PoolClient } from 'pg'
import { generateAgentToken, hashAgentToken } from '../lib/agent-token.js'

// Emissão do token do agente, compartilhada entre a rota do app (POST /arenas/:id/agent-token) e o script agent:token.
export type IssuedAgentToken = { agentId: string; arenaId: string; arenaCode: string; arenaName: string; token: string; revokedAgents: number }

export type IssueAgentTokenResult = { ok: true; issued: IssuedAgentToken } | { ok: false; reason: 'arena_not_found' }

export type RevokedAgentToken = { arenaId: string; arenaCode: string; revokedAgents: number }

export type RevokeAgentTokenResult = { ok: true; revoked: RevokedAgentToken } | { ok: false; reason: 'arena_not_found' }

// Desativa (sem apagar) os agentes ativos da arena; recebe o client para rodar na transação de quem chama.
async function deactivateAgents(client: PoolClient, arenaId: string) {
  const revoked = await client.query('UPDATE agente SET ativo = false WHERE id_arena = $1 AND ativo', [arenaId])
  return revoked.rowCount ?? 0
}

// Executa fn numa transação com a arena bloqueada (FOR UPDATE serializa emissões e revogações concorrentes).
async function withLockedArena<T>(pool: Pool, arenaId: string, fn: (client: PoolClient, arena: { nome: string; codigo_arena: string }) => Promise<T>) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const arena = await client.query('SELECT nome, codigo_arena FROM arena WHERE id_arena = $1 FOR UPDATE', [arenaId])
    if (!arena.rowCount) {
      await client.query('ROLLBACK')
      return null
    }
    const result = await fn(client, arena.rows[0])
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

// Rotação: os agentes ativos da arena são desativados na mesma transação em que o novo é criado.
// O token só existe na resposta; o banco guarda apenas o hash SHA-256.
export async function issueAgentToken(pool: Pool, arenaId: string): Promise<IssueAgentTokenResult> {
  const issued = await withLockedArena(pool, arenaId, async (client, arena) => {
    const revokedAgents = await deactivateAgents(client, arenaId)
    const token = generateAgentToken()
    const { rows } = await client.query(
      'INSERT INTO agente (id_arena, token_hash) VALUES ($1, $2) RETURNING id_agente',
      [arenaId, hashAgentToken(token)],
    )
    return { agentId: rows[0].id_agente, arenaId, arenaCode: arena.codigo_arena, arenaName: arena.nome, token, revokedAgents }
  })
  return issued ? { ok: true, issued } : { ok: false, reason: 'arena_not_found' }
}

// Revogação sem novo token (DELETE /arenas/:id/agent-token). Idempotente: sem agente ativo, revokedAgents = 0.
export async function revokeAgentToken(pool: Pool, arenaId: string): Promise<RevokeAgentTokenResult> {
  const revoked = await withLockedArena(pool, arenaId, async (client, arena) =>
    ({ arenaId, arenaCode: arena.codigo_arena, revokedAgents: await deactivateAgents(client, arenaId) }))
  return revoked ? { ok: true, revoked } : { ok: false, reason: 'arena_not_found' }
}
