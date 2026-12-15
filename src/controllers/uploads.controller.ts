import type { FastifyInstance } from 'fastify'
import multipart from '@fastify/multipart'
import sharp from 'sharp'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { docOnly } from '../schemas/doc-only.js'
import { HttpError, parse } from '../http/errors.js'
import { requireAuth } from '../middlewares/require-auth.js'
import { errorSchema, data } from '../schemas/api.js'
import { storage } from '../services/storage.js'

const MAX_BYTES = 5 * 1024 * 1024
const MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const FORMATS = new Set(['png', 'jpeg', 'webp'])
const CONTEXTS = {
    arena: { folder: 'arenas', size: 1600 },
    court: { folder: 'courts', size: 1600 },
    frame: { folder: 'frames', size: 1600 },
    sponsor: { folder: 'sponsors', size: 800 },
    avatar: { folder: 'avatars', size: 512 },
} as const
const querySchema = z.object({ context: z.enum(['arena', 'court', 'frame', 'sponsor', 'avatar']) }).strict()
const uploadResponseSchema = z.object({
    url: z.string(),
    key: z.string(),
    contentType: z.literal('image/webp'),
    size: z.number().int(),
})

export async function uploadsController(app: FastifyInstance) {
    await app.register(multipart, { limits: { fileSize: MAX_BYTES, files: 1, fields: 0 } })

    const r = app.withTypeProvider<ZodTypeProvider>()

    r.post('/uploads', {
        ...docOnly, preHandler: requireAuth,
        schema: {
            tags: ['uploads'], summary: 'Enviar imagem (multipart/form-data, campo "file", até 5MB)',
            security: [{ bearerAuth: [] }, { cookieAuth: [] }],
            consumes: ['multipart/form-data'],
            querystring: querySchema,
            response: { 201: data(uploadResponseSchema), 400: errorSchema, 401: errorSchema, 403: errorSchema, 413: errorSchema, 415: errorSchema, 503: errorSchema },
        },
    }, async (request, reply) => {
        const { context } = parse(querySchema, request.query)
        const { folder, size } = CONTEXTS[context]

        if (context !== 'avatar') {
            const { rows } = await app.pg.query(
                `SELECT p.codigo FROM usuario_auth ua JOIN usuario u ON u.id_usuario=ua.id_usuario
           JOIN perfil p ON p.id_perfil=u.id_perfil WHERE ua.id_auth=$1`, [request.authUser!.id])
            if (!['CLI', 'ADM'].includes(rows[0]?.codigo)) throw new HttpError(403, 'Seu perfil não tem permissão para enviar este tipo de imagem', 'FORBIDDEN')
        }
        const isFrame = context === 'frame'
        const available = isFrame ? storage.isConfigured() : storage.imagesConfigured()
        if (!available) throw new HttpError(503, 'Armazenamento de imagens não configurado', 'STORAGE_UNAVAILABLE')
        if (!request.isMultipart()) throw new HttpError(415, 'Use multipart/form-data', 'UNSUPPORTED_MEDIA_TYPE')

        const file = await request.file()
        if (!file || file.fieldname !== 'file') throw new HttpError(400, 'Envie o arquivo no campo "file"', 'VALIDATION_ERROR')
        if (!MIMES.has(file.mimetype)) throw new HttpError(415, 'Formato não suportado. Use PNG, JPG ou WebP', 'UNSUPPORTED_MEDIA_TYPE')

        const input = await file.toBuffer() // estoura 413 acima de 5MB

        let output: Buffer
        try {
            const img = sharp(input, { limitInputPixels: 40_000_000 })
            const { format } = await img.metadata()
            if (!format || !FORMATS.has(format)) throw new Error('formato')
            output = await img.rotate().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
                .webp({ quality: 80 }).toBuffer()
        } catch {
            throw new HttpError(415, 'O arquivo não é uma imagem válida (PNG, JPG ou WebP)', 'UNSUPPORTED_MEDIA_TYPE')
        }

        const prefix = context === 'avatar' ? `images/avatars/${request.authUser!.id}` : `images/${folder}`
        const key = `${prefix}/${randomUUID()}.webp`
        const url = isFrame
            ? await storage.putFrame(key, output, 'image/webp')
            : await storage.putImage(key, output, 'image/webp')
        return reply.code(201).send({ data: { url, key, contentType: 'image/webp', size: output.length } })
    })
}