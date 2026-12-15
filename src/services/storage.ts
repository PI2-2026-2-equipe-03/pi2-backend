// Armazenamento no Cloudflare R2 (API compatível com S3).
// S3_PRIVATE_BUCKET é privado (replays e frames): o banco guarda a chave e a leitura usa URL temporária.
// S3_PUBLIC_BUCKET guarda só as imagens públicas (capas, logos e avatares), lidas por S3_PUBLIC_URL.
import {
    DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { HttpError } from '../http/errors.js'

type Settings = { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string }

let cached: { signature: string; client: S3Client } | undefined

function settings(): Settings | null {
    const { S3_ENDPOINT, S3_REGION, S3_PRIVATE_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env
    if (!S3_ENDPOINT || !S3_PRIVATE_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) return null
    return {
        endpoint: S3_ENDPOINT, region: S3_REGION || 'auto', bucket: S3_PRIVATE_BUCKET,
        accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY,
    }
}

/** Base pública de leitura das imagens (sem barra final), ou null se S3_PUBLIC_URL não estiver definida. */
export function publicBaseUrl() {
    return process.env.S3_PUBLIC_URL?.trim().replace(/\/+$/, '') || null
}

/** Bucket das imagens públicas, ou null se S3_PUBLIC_BUCKET não estiver definido. */
export function publicBucket() {
    return process.env.S3_PUBLIC_BUCKET?.trim() || null
}

const PUBLIC_KEY = /^images\/(arenas|courts|sponsors|avatars)\//
const AVATAR_PREFIX = 'images/avatars/'

/** Prefixo dos avatares de uma conta; a barra final indica "todos os objetos" na fila de exclusão. */
export const avatarPrefix = (authId: string) => `${AVATAR_PREFIX}${authId}/`

function connect() {
    const s = settings()
    if (!s) throw new Error('Armazenamento não configurado (S3_ENDPOINT, S3_PRIVATE_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)')
    const signature = JSON.stringify(s)
    if (cached?.signature !== signature) {
        cached = {
            signature,
            client: new S3Client({
                endpoint: s.endpoint, region: s.region, forcePathStyle: true,
                credentials: { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey },
            }),
        }
    }
    return { client: cached.client, bucket: s.bucket }
}

// O bucket de um objeto já gravado é definido pelo prefixo da chave.
function locate(key: string) {
    const target = connect()
    if (!PUBLIC_KEY.test(key)) return target
    const bucket = publicBucket()
    if (!bucket) throw new Error('Armazenamento público não configurado (S3_PUBLIC_BUCKET)')
    return { client: target.client, bucket }
}

function ttl(name: string, fallback: number) {
    const value = Number(process.env[name])
    return Number.isInteger(value) && value > 0 ? value : fallback
}

export const uploadUrlTtlSeconds = () => ttl('UPLOAD_URL_TTL_SECONDS', 600)

// Objeto mutável para permitir substituir as operações nos testes (vi.spyOn).
export const storage = {
    isConfigured() {
        return settings() !== null
    },

    // Imagens públicas exigem também S3_PUBLIC_URL e um S3_PUBLIC_BUCKET diferente do privado:
    // liberar leitura anônima no S3_PRIVATE_BUCKET exporia replays e frames.
    imagesConfigured() {
        const s = settings()
        const bucket = publicBucket()
        return s !== null && bucket !== null && bucket !== s.bucket && Boolean(publicBaseUrl())
    },

    // Grava no bucket público; cópia opcional no backup (falha no backup não derruba o upload).
    // Avatares são dados pessoais e não vão para o backup.
    // A URL devolvida usa S3_PUBLIC_URL (leitura), e não S3_ENDPOINT (API S3, só escrita).
    async putImage(key: string, body: Buffer, contentType: string) {
        if (!this.imagesConfigured()) throw new Error('Armazenamento público não configurado (S3_PUBLIC_BUCKET, S3_PUBLIC_URL)')
        const { client } = connect()
        const put = (Bucket: string) => client.send(new PutObjectCommand({
            Bucket, Key: key, Body: body, ContentType: contentType,
            CacheControl: 'public, max-age=31536000, immutable',
        }))
        await put(publicBucket()!)
        const backup = process.env.S3_BACKUP_BUCKET
        if (backup && !key.startsWith(AVATAR_PREFIX)) {
            await put(backup).catch(e => console.warn(`Falha no backup da imagem ${key}: ${(e as Error).message}`))
        }
        return `${publicBaseUrl()!}/${key}`
    },

    // Frame manual mostra a quadra pela câmera: fica no bucket privado, com URL temporária para a prévia.
    async putFrame(key: string, body: Buffer, contentType: string) {
        const { client, bucket } = connect()
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }))
        return this.presignGet(key)
    },

    async presignPut(key: string, contentType: string) {
        const { client, bucket } = connect()
        const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType })
        const url = await getSignedUrl(client, command, { expiresIn: uploadUrlTtlSeconds() })
        return { url, method: 'PUT' as const, headers: { 'Content-Type': contentType } }
    },

    async exists(key: string): Promise<{ ok: boolean; size?: number }> {
        const { client, bucket } = connect()
        try {
            const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
            return { ok: true, size: head.ContentLength }
        } catch (error) {
            const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
            if (status === 404 || (error as Error).name === 'NotFound') return { ok: false }
            throw error
        }
    },

    // DeleteObject é idempotente: objeto ausente não gera erro.
    async remove(key: string) {
        const { client, bucket } = locate(key)
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
    },

    /** Chaves de todos os objetos sob o prefixo. */
    async list(prefix: string) {
        const { client, bucket } = locate(prefix)
        const keys: string[] = []
        let token: string | undefined
        do {
            const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }))
            keys.push(...(page.Contents ?? []).flatMap(object => object.Key ? [object.Key] : []))
            token = page.IsTruncated ? page.NextContinuationToken : undefined
        } while (token)
        return keys
    },

    async presignGet(key: string, downloadName?: string) {
        const { client, bucket } = connect()
        const command = new GetObjectCommand({
            Bucket: bucket, Key: key,
            ...(downloadName ? { ResponseContentDisposition: `attachment; filename="${downloadName}"` } : {}),
        })
        return getSignedUrl(client, command, { expiresIn: ttl('DOWNLOAD_URL_TTL_SECONDS', 3600) })
    },
}

/** Chaves do vídeo e da miniatura: replays/<arena>/<quadra>/<AAAA>/<MM>/<DD>/<replay>.(mp4|jpg) */
export function replayObjectKeys(r: { arenaId: string; courtId: string; recordingDate: string; replayId: string }) {
    const [year, month, day] = r.recordingDate.split('-')
    const base = `replays/${r.arenaId}/${r.courtId}/${year}/${month}/${day}/${r.replayId}`
    return { video: `${base}.mp4`, thumb: `${base}.jpg` }
}

/** Chave do frame de referência da câmera: um objeto por câmera, sobrescrito a cada captura. */
export function frameObjectKey(arenaId: string, cameraId: string) {
    return `frames/${arenaId}/${cameraId}.jpg`
}

export function thumbKeyOf(videoKey: string) {
    return videoKey.replace(/\.mp4$/, '.jpg')
}

const isAbsoluteUrl = (value: string) => /^https?:\/\//i.test(value)

/** Chave do objeto no bucket a partir de arquivo_url; null para URLs externas (legado). */
export function toObjectKey(arquivoUrl: string | null) {
    if (!arquivoUrl) return null
    return isAbsoluteUrl(arquivoUrl) ? null : arquivoUrl
}

/** Converte arquivo_url em link utilizável: URLs absolutas (legado) passam direto, chaves viram URL temporária. */
export async function toMediaUrl(arquivoUrl: string, downloadName?: string): Promise<string>
export async function toMediaUrl(arquivoUrl: string | null, downloadName?: string): Promise<string | null>
export async function toMediaUrl(arquivoUrl: string | null, downloadName?: string) {
    if (!arquivoUrl) return null
    if (isAbsoluteUrl(arquivoUrl)) return arquivoUrl
    if (!storage.isConfigured()) throw new HttpError(503, 'Armazenamento de vídeos indisponível', 'STORAGE_UNAVAILABLE')
    return storage.presignGet(arquivoUrl, downloadName)
}

/** URL temporária da miniatura, derivada da chave do vídeo; null quando não há objeto no bucket (URL externa). */
export async function toThumbnailUrl(arquivoUrl: string | null) {
    const key = toObjectKey(arquivoUrl)
    return key?.endsWith('.mp4') ? toMediaUrl(thumbKeyOf(key)) : null
}
