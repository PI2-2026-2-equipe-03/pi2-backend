// Fila de exclusão de objetos do bucket que não pertencem a replays (frames de referência).
// O enfileiramento acontece na transação da rota: uma falha do bucket não perde o objeto
// nem quebra a rota — o processamento assíncrono tenta de novo com backoff exponencial.
import type { Pool } from 'pg'
import type { Db } from '../repositories/errors.js'
import { publicBaseUrl, storage } from './storage.js'

/** Motivos aceitos pela fila (coluna object_deletion_job.motivo). */
export type ObjectDeletionReason = 'camera_excluida' | 'frame_manual_substituido'

// Enfileirar sempre com ON CONFLICT: uma chave reaproveitada (o frame do agente de uma câmera
// recriada com o mesmo id) volta para a fila em vez de ficar concluída.
const ENQUEUE_SQL = `INSERT INTO object_deletion_job (chave_objeto, motivo)
     VALUES ($1, $2)
     ON CONFLICT (chave_objeto) DO UPDATE SET concluido_em = NULL, tentativas = 0, proxima_tentativa_em = NULL`

/**
 * Enfileira as chaves para exclusão no bucket. Lista vazia não faz nada.
 * Recebe o client da transação da rota, para a exclusão no banco e o
 * enfileiramento ficarem atômicos.
 */
export async function enqueueObjectDeletion(
    client: Db, keys: (string | null | undefined)[], motivo: ObjectDeletionReason,
) {
    for (const key of keys) {
        if (!key) continue
        await client.query(ENQUEUE_SQL, [key, motivo])
    }
}

/**
 * Chave do objeto no bucket a partir da URL pública de um frame manual.
 * Só confia no prefixo images/frames/: em qualquer outro caso devolve null,
 * porque images/courts/ pode ser a foto da quadra em uso.
 */
export function managedFrameKey(url: string | null | undefined): string | null {
    const base = publicBaseUrl()
    if (!url || !base) return null
    const prefix = `${base}/images/frames/`
    if (!url.startsWith(prefix)) return null
    const name = url.slice(prefix.length)
    // só um nome de arquivo simples, como os que o POST /uploads gera: sem subpasta, "..", query ou fragmento
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) return null
    return `images/frames/${name}`
}

// Mesmo laço de deleteStoredMedia: um job por vez com FOR UPDATE SKIP LOCKED, até 100 por
// execução e backoff exponencial (teto de 1440 minutos). DeleteObject é idempotente.
export async function deleteQueuedObjects(pool: Pool) {
    if (!storage.isConfigured()) {
        const { rows } = await pool.query('SELECT count(*)::int AS n FROM object_deletion_job WHERE concluido_em IS NULL')

        if (rows[0].n) console.warn(`Armazenamento não configurado: ${rows[0].n} objetos pendentes de exclusão`)

        return { completed: 0, configured: false }
    }
    let completed = 0
    const failures: string[] = []
    for (let i = 0; i < 100; i++) {
        const client = await pool.connect()
        let job
        try {
            await client.query('BEGIN')
            job = (await client.query(`SELECT * FROM object_deletion_job
        WHERE concluido_em IS NULL AND (proxima_tentativa_em IS NULL OR proxima_tentativa_em <= now())
        ORDER BY criado_em,chave_objeto LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0]
            if (!job) { await client.query('COMMIT'); break }
            await storage.remove(job.chave_objeto)
            await client.query('UPDATE object_deletion_job SET concluido_em=now() WHERE chave_objeto=$1', [job.chave_objeto])
            await client.query('COMMIT')
            completed++
        } catch (error) {
            await client.query('ROLLBACK')
            if (!job) throw error
            await client.query(`UPDATE object_deletion_job
        SET tentativas=LEAST(tentativas+1,32767),
            proxima_tentativa_em=now()+LEAST(power(2,tentativas),1440)*INTERVAL '1 minute',
            ultimo_erro=$2
        WHERE chave_objeto=$1`, [job.chave_objeto, (error as Error).message])
            failures.push(`${job.chave_objeto}: ${(error as Error).message}`)
        } finally { client.release() }
    }
    if (failures.length) throw new Error(`${failures.length} exclusões no storage falharam (${failures[0]})`)
    return { completed, configured: true }
}
