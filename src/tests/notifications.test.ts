import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { email } from '../services/email.js'
import { notify } from '../services/notifications.js'

const content = { subject: 'Assunto', html: '<p>Olá, código abc.123456</p>', text: 'Olá, código abc.123456' }
const to = 'pessoa@exemplo.test'

describe('notify (envio best-effort)', () => {
  const log = { warn: vi.fn(), error: vi.fn() }
  let send: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.stubEnv('SMTP_HOST', 'smtp.exemplo.test')
    vi.stubEnv('SMTP_USER', 'conta@exemplo.test')
    vi.stubEnv('SMTP_PASS', 'senha-ficticia')
    vi.stubEnv('EMAIL_FROM', 'Repeteco <conta@exemplo.test>')
    send = vi.spyOn(email, 'send').mockResolvedValue({ id: 'id-1' })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    log.warn.mockReset()
    log.error.mockReset()
  })

  it('envia a mensagem e retorna true', async () => {
    await expect(notify(log, to, content, { flow: 'teste' })).resolves.toBe(true)
    expect(send).toHaveBeenCalledWith({ to, ...content })
    expect(log.error).not.toHaveBeenCalled()
  })

  it('sem SMTP configurado não tenta enviar, avisa no log e retorna false', async () => {
    vi.stubEnv('SMTP_HOST', '')

    await expect(notify(log, to, content, { flow: 'teste' })).resolves.toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith({ flow: 'teste' }, expect.any(String))
  })

  it('falha no envio não propaga: registra erro e retorna false', async () => {
    const failure = new Error('SMTP indisponível')
    send.mockRejectedValueOnce(failure)

    await expect(notify(log, to, content, { flow: 'teste' })).resolves.toBe(false)
    expect(log.error).toHaveBeenCalledWith({ flow: 'teste', err: failure }, expect.any(String))
  })

  it('o log não leva destinatário, corpo nem token', async () => {
    send.mockRejectedValueOnce(new Error('SMTP indisponível'))
    await notify(log, to, content, { flow: 'teste' })

    const logged = JSON.stringify(log.error.mock.calls, (_, value) => value instanceof Error ? value.message : value)
    for (const secret of [to, content.html, 'abc.123456']) expect(logged).not.toContain(secret)
  })
})
