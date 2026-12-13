// Troca o prefixo S3_ENDPOINT pelo S3_PUBLIC_URL nas URLs de imagem já gravadas (issue #99, seção 9).
// Antes do conserto, POST /uploads devolvia `${S3_ENDPOINT}/<chave>`, endereço que o navegador não lê.
// Idempotente: só reescreve URLs que começam com o prefixo antigo e ainda não com o novo; rodar de novo não altera nada.
// Uso: npm run db:migrate-image-urls   (precisa de DATABASE_URL, S3_ENDPOINT e S3_PUBLIC_URL)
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

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { DATABASE_URL, S3_ENDPOINT, S3_PUBLIC_URL } = process.env
  if (!DATABASE_URL) throw new Error('Defina DATABASE_URL')
  if (!S3_ENDPOINT || !S3_PUBLIC_URL) throw new Error('Defina S3_ENDPOINT (prefixo antigo) e S3_PUBLIC_URL (prefixo novo)')
  const pool = new Pool({ connectionString: DATABASE_URL })
  try {
    console.log(JSON.stringify(await migrateImageUrls(pool, S3_ENDPOINT, S3_PUBLIC_URL)))
  } finally { await pool.end() }
}
