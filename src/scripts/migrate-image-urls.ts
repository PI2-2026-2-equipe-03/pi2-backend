// Reescreve as URLs de imagem já gravadas para a base pública atual (issues #99 e #103) e converte
// os frames manuais em chave do bucket privado. Copie os objetos para S3_PUBLIC_BUCKET antes (ver README).
// Bases antigas: S3_ENDPOINT (URLs anteriores à #99) e S3_OLD_PUBLIC_URL (base pública do bucket anterior).
// Idempotente: rodar de novo não altera nada.
// Uso: npm run db:migrate-image-urls   (precisa de DATABASE_URL e S3_PUBLIC_URL)
import { Pool } from 'pg'
import type { Db } from '../repositories/errors.js'

const TARGETS = [
  { table: 'arena', column: 'foto_url' },
  { table: 'quadra', column: 'foto_url' },
  { table: 'patrocinador', column: 'foto_url' },
  { table: '"user"', column: 'image' }, // avatar do usuário (Better Auth)
] as const

const trimSlashes = (value: string) => value.trim().replace(/\/+$/, '')

export async function migrateImageUrls(db: Db, oldBase: string, newBase: string) {
  const from = trimSlashes(oldBase)
  const to = trimSlashes(newBase)
  const result: Record<string, number> = {}
  if (!from || !to || from === to) return result
  for (const { table, column } of TARGETS) {
    // left(...) em vez de LIKE: o endpoint pode conter % ou _. O teste do prefixo novo protege o caso em
    // que ele começa pelo antigo (ex.: .../bucket), onde uma segunda execução reescreveria de novo.
    const { rowCount } = await db.query(
      `UPDATE ${table} SET ${column} = $2 || substr(${column}, length($1) + 1)
        WHERE left(${column}, length($1) + 1) = $1 || '/'
          AND NOT (left(${column}, length($2) + 1) = $2 || '/')`,
      [from, to],
    )
    result[`${table.replaceAll('"', '')}.${column}`] = rowCount ?? 0
  }
  return result
}

// Frame manual deixa de ser URL pública: passa a guardar só a chave, lida por URL assinada.
export async function migrateManualFrames(db: Db, bases: string[]) {
  let total = 0
  for (const base of bases.map(trimSlashes).filter(Boolean)) {
    const { rowCount } = await db.query(
      `UPDATE camera_frame SET chave_objeto = substr(url_externa, length($1) + 2), url_externa = NULL
        WHERE left(url_externa, length($1) + 1) = $1 || '/'
          AND substr(url_externa, length($1) + 2) ~ '^images/frames/[A-Za-z0-9_-]+\\.webp$'`,
      [base],
    )
    total += rowCount ?? 0
  }
  return total
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { DATABASE_URL, S3_ENDPOINT, S3_OLD_PUBLIC_URL, S3_PUBLIC_URL } = process.env
  if (!DATABASE_URL) throw new Error('Defina DATABASE_URL')
  if (!S3_PUBLIC_URL) throw new Error('Defina S3_PUBLIC_URL (prefixo novo)')
  const oldBases = [S3_ENDPOINT, S3_OLD_PUBLIC_URL].filter((base): base is string => Boolean(base))
  const pool = new Pool({ connectionString: DATABASE_URL })
  try {
    for (const base of oldBases) console.log(JSON.stringify(await migrateImageUrls(pool, base, S3_PUBLIC_URL)))
    // inclui a base atual: um domínio próprio pode ter sido movido para o bucket novo
    const frames = await migrateManualFrames(pool, [...oldBases, S3_PUBLIC_URL])
    console.log(JSON.stringify({ 'camera_frame.chave_objeto': frames }))
  } finally { await pool.end() }
}
