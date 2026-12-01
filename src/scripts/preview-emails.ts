// Envia todos os templates de e-mail, com dados fictícios, para o Mailpit local (caixa de testes do dev).
// Uso: npm run email:preview  (Mailpit em http://localhost:8025)
// Sempre usa o Mailpit, nunca o SMTP do .env: o preview não chega a caixas reais.
import * as templates from '../services/email-templates.js'
import type { EmailContent } from '../services/email-templates.js'

// Novo template: adicione aqui os dados de exemplo. Template sem exemplo é listado como pendente.
const samples: Record<string, unknown> = {
  passwordRecoveryEmail: { token: '00000000-0000-4000-8000-000000000000.123456', expiresInMinutes: 10 },
  passwordChangedEmail: {},
  welcomeEmail: {},
  managerApprovedEmail: {},
  managerRejectedEmail: {},
  accountClosedEmail: {},
}

process.env.NODE_ENV = 'development'
process.env.SMTP_HOST = process.env.MAILPIT_HOST || 'localhost'
process.env.SMTP_PORT = process.env.MAILPIT_SMTP_PORT || '1025'
process.env.SMTP_USER = 'preview'
process.env.SMTP_PASS = 'preview'
process.env.EMAIL_FROM = 'Repeteco <nao-responda@repeteco.local>'
// Links e logo apontam para o frontend (BETTER_AUTH_URL); EMAIL_SUPPORT do ambiente define se o bloco de suporte aparece.
// Para ver a variação sem suporte: EMAIL_SUPPORT= npm run email:preview

const { email } = await import('../services/email.js')

const missing: string[] = []
for (const [name, render] of Object.entries(templates)) {
  if (typeof render !== 'function') continue
  if (!(name in samples)) { missing.push(name); continue }
  const content = (render as (data: unknown) => EmailContent)(samples[name])
  try {
    await email.send({ to: 'preview@repeteco.local', ...content })
    console.log(`enviado: ${name}`)
  } catch (error) {
    console.error(`falhou: ${name} (${(error as Error).message}). O Mailpit está no ar? docker compose up -d mailpit`)
    process.exitCode = 1
  }
}
if (missing.length) console.warn(`sem dados de exemplo: ${missing.join(', ')}`)
console.log(`Abra http://localhost:${process.env.MAILPIT_UI_PORT || 8025}`)
