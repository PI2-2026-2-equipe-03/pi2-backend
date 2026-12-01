// Envio best-effort: a operação de negócio já foi confirmada e o e-mail é só um aviso.
// Falha (ou serviço não configurado) é registrada no log e nunca propaga, para não alterar a resposta da API.
// Fluxos em que o e-mail é parte da operação (ex.: recuperação de senha) usam email.send direto, dentro da transação.
import type { FastifyBaseLogger } from 'fastify'
import { email } from './email.js'
import type { EmailContent } from './email-templates.js'

type NotifyLogger = Pick<FastifyBaseLogger, 'warn' | 'error'>

/** Retorna se o e-mail foi aceito pelo SMTP. O log leva só o contexto: nunca destinatário, corpo ou token. */
export async function notify(log: NotifyLogger, to: string, content: EmailContent, context: Record<string, unknown> = {}) {
  if (!email.isConfigured()) {
    log.warn(context, 'Serviço de e-mail não configurado: aviso não enviado')
    return false
  }
  try {
    await email.send({ to, ...content })
    return true
  } catch (error) {
    log.error({ ...context, err: error }, 'Falha no envio de e-mail')
    return false
  }
}
