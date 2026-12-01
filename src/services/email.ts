// Envio de e-mails transacionais por SMTP (hoje, Gmail com senha de app).
// Usado pelas rotas próprias (ex.: recuperação de senha) e, quando necessário, pelos callbacks de envio do Better Auth.
// Trocar de provedor (ex.: Resend, quando houver domínio) muda só este arquivo: a API pública é isConfigured/send.
import { createTransport } from 'nodemailer'

type Settings = { host: string; port: number; user: string; pass: string; from: string }

export type EmailMessage = { to: string; subject: string; html: string; text: string }

let cached: { signature: string; transport: ReturnType<typeof createSmtpTransport> } | undefined

function settings(): Settings | null {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, EMAIL_FROM } = process.env
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !EMAIL_FROM) return null
  const port = Number(SMTP_PORT || 465)
  if (!Number.isInteger(port) || port <= 0) return null
  return { host: SMTP_HOST, port, user: SMTP_USER, pass: SMTP_PASS, from: EMAIL_FROM }
}

// Caixa de testes local (Mailpit) não usa TLS. Só é aceita fora de produção, como no deliveryUrl().
const LOCAL_SMTP_HOSTS = ['localhost', '127.0.0.1', '::1', 'mailpit']
const isLocalSmtp = (host: string) => process.env.NODE_ENV !== 'production' && LOCAL_SMTP_HOSTS.includes(host)

function createSmtpTransport(s: Settings) {
  const local = isLocalSmtp(s.host)
  return createTransport({
    host: s.host, port: s.port,
    // 465: TLS desde a conexão; 587: STARTTLS obrigatório. Fora do SMTP local, nunca envia em texto puro.
    secure: !local && s.port === 465, requireTLS: !local && s.port !== 465, ignoreTLS: local,
    auth: { user: s.user, pass: s.pass },
    // Limites curtos: o envio acontece dentro da requisição HTTP.
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
  })
}

function connect() {
  const s = settings()
  if (!s) throw new Error('Serviço de e-mail não configurado (SMTP_HOST, SMTP_USER, SMTP_PASS, EMAIL_FROM)')
  const signature = JSON.stringify(s)
  if (cached?.signature !== signature) cached = { signature, transport: createSmtpTransport(s) }
  return { transport: cached.transport, from: s.from }
}

// Objeto mutável para permitir substituir o envio nos testes (vi.spyOn).
export const email = {
  isConfigured() {
    return settings() !== null
  },

  async send({ to, subject, html, text }: EmailMessage) {
    const { transport, from } = connect()
    try {
      const info = await transport.sendMail({ from, to, subject, html, text })
      return { id: info.messageId }
    } catch (error) {
      // A resposta do servidor SMTP fica só na causa, sem chegar ao cliente da API.
      const code = (error as { code?: string }).code ?? 'UNKNOWN'
      throw new Error(`Falha no envio de e-mail (${code})`, { cause: error })
    }
  },
}
