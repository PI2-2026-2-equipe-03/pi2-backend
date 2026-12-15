import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authPool } from '../lib/auth.js'
import { verifyPassword } from '../lib/password.js'
import { HttpError, parse } from '../http/errors.js'
import { requireAuth } from '../middlewares/require-auth.js'
import { registrarFalha } from '../services/account-lockout.js'
import { notify } from '../services/notifications.js'
import { enqueueObjectDeletion } from '../services/object-deletion.js'
import { avatarPrefix } from '../services/storage.js'
import { accountClosedEmail } from '../services/email-templates.js'
import { docOnly } from '../schemas/doc-only.js'
import { errorSchema, messageSchema } from '../schemas/api.js'

const closeAccountSchema = z.object({
    password: z.string().min(1, 'Informe sua senha'),
}).strict()

export async function accountController(app: FastifyInstance) {
    app.delete('/me', {
        ...docOnly,
        preHandler: requireAuth,
        schema: {
            tags: ['auth'],
            summary: 'Encerrar a conta do usuário autenticado',
            security: [{ bearerAuth: [] }],
            body: closeAccountSchema,
            response: {
                200: messageSchema,
                400: errorSchema,
                401: errorSchema,
                403: errorSchema,
                409: errorSchema,
                429: errorSchema,
            },
        },
    }, async (request, reply) => {
        const { password } = parse(closeAccountSchema, request.body)
        const authUser = request.authUser!
        const client = await authPool.connect()
        let transactionOpen = false
        let originalEmail = ''

        try {
            await client.query('BEGIN')
            transactionOpen = true

            for (const key of [
                `close-account:${authUser.id}`,
                'close-last-admin',
            ]) {
                await client.query(
                    'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                    [key],
                )
            }

            const ownerResult = await client.query<{
                id_usuario: string
                email: string
                telefone: string | null
            }>(
                `SELECT u.id_usuario, u.email, u.telefone
                 FROM usuario_auth ua
                 JOIN usuario u ON u.id_usuario = ua.id_usuario
                 WHERE ua.id_auth = $1
                 FOR UPDATE OF u`,
                [authUser.id],
            )

            const owner = ownerResult.rows[0]

            if (!owner) {
                throw new HttpError(403, 'Perfil do usuário não encontrado', 'INCOMPLETE_ACCOUNT')
            }

            const userId = owner.id_usuario
            originalEmail = owner.email.trim().toLowerCase()

            const lockKeys = [
                `login-email:${originalEmail}`,
                `signup-email:${originalEmail}`,
                ...(owner.telefone ? [`signup-phone:${owner.telefone}`] : []),
            ].sort()

            for (const key of lockKeys) {
                await client.query(
                    'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                    [key],
                )
            }

            const blocked = await client.query(
                `SELECT 1 FROM auth_login_attempt
                 WHERE email = $1 AND ip = $2 AND bloqueado_ate > now()`,
                [originalEmail, request.ip],
            )

            if (blocked.rowCount) {
                throw new HttpError(
                    429,
                    'Conta temporariamente bloqueada por 15 minutos',
                    'ACCOUNT_LOCKED',
                )
            }

            const credential = await client.query<{ password: string | null }>(
                `SELECT password FROM account
                 WHERE "userId" = $1 AND "providerId" = 'credential'
                 FOR UPDATE`,
                [authUser.id],
            )

            const storedPassword = credential.rows[0]?.password
            const validPassword = storedPassword
                ? await verifyPassword({ password, hash: storedPassword })
                : false

            if (!validPassword) {
                const failure = await registrarFalha(originalEmail, request.ip, client)

                await client.query('COMMIT')
                transactionOpen = false

                if (failure.bloqueado) {
                    return reply.code(429).send({
                        error: {
                            code: 'ACCOUNT_LOCKED',
                            message: 'Limite de tentativas atingido. Tente novamente em 15 minutos',
                        },
                    })
                }

                return reply.code(403).send({
                    error: {
                        code: 'INVALID_PASSWORD',
                        message: 'Senha incorreta',
                    },
                })
            }

            const manager = await client.query(
                'SELECT 1 FROM gestor_arena WHERE id_usuario = $1',
                [userId],
            )

            if (manager.rowCount) {
                const arenas = await client.query(
                    'SELECT 1 FROM arena WHERE id_gestor = $1 LIMIT 1',
                    [userId],
                )

                if (arenas.rowCount) {
                    throw new HttpError(
                        409,
                        'Remova as arenas vinculadas antes de encerrar sua conta',
                        'ACCOUNT_HAS_ARENAS',
                    )
                }
            }

            const administrator = await client.query(
                'SELECT 1 FROM administrador WHERE id_usuario = $1',
                [userId],
            )

            if (administrator.rowCount) {
                const admins = await client.query<{ total: number }>(
                    'SELECT count(*)::int AS total FROM administrador',
                )

                if (admins.rows[0].total <= 1) {
                    throw new HttpError(
                        409,
                        'O último administrador não pode encerrar sua conta',
                        'LAST_ADMIN',
                    )
                }
            }

            await client.query(
                `DELETE FROM manager_request
                 WHERE id_usuario = $1`,
                [userId],
            )

            await client.query(
                'DELETE FROM gestor_arena WHERE id_usuario = $1',
                [userId],
            )

            await client.query(
                'DELETE FROM administrador WHERE id_usuario = $1',
                [userId],
            )

            await client.query(
                `UPDATE usuario
                 SET nome = 'Conta encerrada',
                     email = 'encerrada-' || id_usuario::text || '@conta-encerrada.invalid',
                     telefone = NULL,
                     senha_hash = NULL,
                     id_perfil = 3,
                     encerrado_em = now()
                 WHERE id_usuario = $1`,
                [userId],
            )

            await client.query(
                'DELETE FROM auth_login_attempt WHERE lower(email) = $1',
                [originalEmail],
            )

            await client.query(
                'DELETE FROM password_recovery_request WHERE lower(email) = $1',
                [originalEmail],
            )

            await client.query(
                'DELETE FROM "verification" WHERE lower(identifier) = $1',
                [originalEmail],
            )

            await client.query(
                'DELETE FROM "user" WHERE id = $1',
                [authUser.id],
            )

            // na mesma transação: o avatar não fica órfão se o armazenamento falhar agora
            await enqueueObjectDeletion(client, [avatarPrefix(authUser.id)], 'conta_encerrada')

            await client.query('COMMIT')
            transactionOpen = false
        } catch (error) {
            if (transactionOpen) {
                await client.query('ROLLBACK')
                transactionOpen = false
            }
            throw error
        } finally {
            client.release()
        }

        await notify(
            request.log,
            originalEmail,
            accountClosedEmail(),
            { flow: 'account-closed' },
        )

        return reply.code(200).send({
            message: 'Conta encerrada com sucesso',
        })
    })
}
