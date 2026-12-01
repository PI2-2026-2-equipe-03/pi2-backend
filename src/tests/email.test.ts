import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { sendMailMock, createTransportMock } = vi.hoisted(() => {
  const sendMailMock = vi.fn()
  return { sendMailMock, createTransportMock: vi.fn(() => ({ sendMail: sendMailMock })) }
})

vi.mock('nodemailer', () => ({ createTransport: createTransportMock }))

import { email } from '../services/email.js'

const message = { to: 'atleta@exemplo.test', subject: 'Assunto', html: '<p>Olá</p>', text: 'Olá' }

describe('Serviço de e-mail (SMTP)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SMTP_HOST', 'smtp.exemplo.test')
    vi.stubEnv('SMTP_PORT', '465')
    vi.stubEnv('SMTP_USER', 'conta@exemplo.test')
    vi.stubEnv('SMTP_PASS', 'senha-ficticia')
    vi.stubEnv('EMAIL_FROM', 'Repeteco <conta@exemplo.test>')
    sendMailMock.mockResolvedValue({ messageId: '<id-1@exemplo.test>' })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each(['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_FROM'])('não está configurado sem %s', variable => {
    vi.stubEnv(variable, '')
    expect(email.isConfigured()).toBe(false)
  })

  it('não está configurado com porta inválida', () => {
    vi.stubEnv('SMTP_PORT', 'abc')
    expect(email.isConfigured()).toBe(false)
  })

  it('está configurado com todas as variáveis', () => {
    expect(email.isConfigured()).toBe(true)
  })

  it('sem configuração lança erro sem abrir conexão SMTP', async () => {
    vi.stubEnv('SMTP_PASS', '')

    await expect(email.send(message)).rejects.toThrow('Serviço de e-mail não configurado')
    expect(createTransportMock).not.toHaveBeenCalled()
    expect(sendMailMock).not.toHaveBeenCalled()
  })

  it('monta a mensagem com o remetente configurado', async () => {
    const result = await email.send(message)

    expect(result).toEqual({ id: '<id-1@exemplo.test>' })
    expect(sendMailMock).toHaveBeenCalledWith({ from: 'Repeteco <conta@exemplo.test>', ...message })
  })

  it('usa TLS direto na porta 465 e porta 465 como padrão', async () => {
    vi.stubEnv('SMTP_PORT', '')
    vi.stubEnv('SMTP_HOST', 'smtp-465.exemplo.test')
    await email.send(message)

    expect(createTransportMock).toHaveBeenLastCalledWith(expect.objectContaining({
      host: 'smtp-465.exemplo.test', port: 465, secure: true, requireTLS: false,
      auth: { user: 'conta@exemplo.test', pass: 'senha-ficticia' },
    }))
  })

  it('exige STARTTLS na porta 587', async () => {
    vi.stubEnv('SMTP_PORT', '587')
    await email.send(message)

    expect(createTransportMock).toHaveBeenLastCalledWith(expect.objectContaining({ port: 587, secure: false, requireTLS: true }))
  })

  it('aceita SMTP local sem TLS fora de produção (Mailpit)', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('SMTP_HOST', 'mailpit')
    vi.stubEnv('SMTP_PORT', '1025')
    await email.send(message)

    expect(createTransportMock).toHaveBeenLastCalledWith(expect.objectContaining({
      host: 'mailpit', port: 1025, secure: false, requireTLS: false, ignoreTLS: true,
    }))
  })

  it('exige TLS mesmo com host local em produção', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('SMTP_HOST', 'localhost')
    vi.stubEnv('SMTP_PORT', '1025')
    await email.send(message)

    expect(createTransportMock).toHaveBeenLastCalledWith(expect.objectContaining({
      host: 'localhost', secure: false, requireTLS: true, ignoreTLS: false,
    }))
  })

  it('converte falha do SMTP em erro sem expor a resposta do servidor', async () => {
    const error = Object.assign(new Error('535-5.7.8 Username and Password not accepted'), { code: 'EAUTH' })
    sendMailMock.mockRejectedValueOnce(error)

    const failure = await email.send(message).catch((e: Error) => e)

    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('Falha no envio de e-mail (EAUTH)')
    expect((failure as Error).cause).toBe(error)
  })

  it('usa código genérico quando a falha não informa código', async () => {
    sendMailMock.mockRejectedValueOnce(new Error('socket hang up'))

    await expect(email.send(message)).rejects.toThrow('Falha no envio de e-mail (UNKNOWN)')
  })

  it('reaproveita o transporte entre envios e recria quando a configuração muda', async () => {
    vi.stubEnv('SMTP_USER', 'conta-a@exemplo.test')
    await email.send(message)
    await email.send(message)
    expect(createTransportMock).toHaveBeenCalledTimes(1)

    vi.stubEnv('SMTP_USER', 'conta-b@exemplo.test')
    await email.send(message)
    expect(createTransportMock).toHaveBeenCalledTimes(2)
    expect(createTransportMock).toHaveBeenLastCalledWith(expect.objectContaining({
      auth: { user: 'conta-b@exemplo.test', pass: 'senha-ficticia' },
    }))
  })
})

