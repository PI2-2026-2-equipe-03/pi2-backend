import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as templates from '../services/email-templates.js'
import { escapeHtml } from '../services/email-layout.js'

const {
  passwordRecoveryEmail, passwordChangedEmail, welcomeEmail, managerApprovedEmail, managerRejectedEmail, accountClosedEmail,
} = templates

const token = '00000000-0000-4000-8000-000000000000.123456'
const all = {
  passwordRecoveryEmail: () => passwordRecoveryEmail({ token, expiresInMinutes: 10 }),
  passwordChangedEmail, welcomeEmail, managerApprovedEmail, managerRejectedEmail, accountClosedEmail,
}

describe('Templates de e-mail', () => {
  beforeEach(() => {
    vi.stubEnv('BETTER_AUTH_URL', 'https://app.exemplo.test/')
    vi.stubEnv('EMAIL_SUPPORT', 'suporte@exemplo.test')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('todo template exportado está coberto por estes testes', () => {
    const exported = Object.entries(templates).filter(([, value]) => typeof value === 'function').map(([name]) => name)
    expect(exported.sort()).toEqual(Object.keys(all).sort())
  })

  it.each(Object.entries(all))('%s gera assunto, HTML com layout padrão e texto puro', (_, render) => {
    const { subject, html, text } = render()

    expect(subject).toMatch(/repeteco/i)
    expect(html).toMatch(/^<!doctype html>/)
    expect(html).toContain('lang="pt-BR"')
    expect(html).toContain('https://app.exemplo.test/icon-192.png')
    expect(html).toContain('Este é um e-mail automático, por favor não responda.')
    expect(text).toContain('Este é um e-mail automático, por favor não responda.')
    expect(text).not.toMatch(/<[a-z]/i)
  })

  it.each(Object.entries(all))('%s usa só recursos aceitos pelos clientes de e-mail', (_, render) => {
    const { html } = render()

    for (const unsupported of ['display:flex', 'display: flex', 'inline-flex', 'gap:', '<script', '<svg', 'material-symbols', 'googleusercontent', 'box-shadow', 'href="#']) {
      expect(html, unsupported).not.toContain(unsupported)
    }
  })

  it.each(Object.entries(all))('%s é responsivo: um único <style> no <head>, só com @media e classes em-*', (_, render) => {
    const { html } = render()
    const head = html.slice(0, html.indexOf('</head>'))
    const styles = html.match(/<style>([\s\S]*?)<\/style>/g) ?? []

    expect(styles).toHaveLength(1)
    expect(head).toContain(styles[0])
    const css = styles[0]!.replace(/<\/?style>/g, '').trim()
    expect(css).toMatch(/^@media only screen and \(max-width:480px\) \{[\s\S]*\}$/)

    const used = [...html.matchAll(/class="([^"]+)"/g)].flatMap(match => match[1]!.split(' '))
    expect(used.length).toBeGreaterThan(0)
    for (const name of used) {
      expect(name).toMatch(/^em-[a-z0-9-]+$/)
      expect(css, name).toContain(`.${name} `)
    }
    // O layout inline continua fluido para quem ignora a media query.
    expect(html).toContain('width="600" style="width:100%;max-width:600px;"')
  })

  it.each(Object.entries(all))('%s carrega Poppins/Geologica escondido do Outlook para Windows', (_, render) => {
    const { html } = render()
    const head = html.slice(0, html.indexOf('</head>'))
    const conditional = head.match(/<!--\[if !mso\]><!-->([\s\S]*?)<!--<!\[endif\]-->/)

    expect(conditional?.[1]).toContain('https://fonts.googleapis.com/css2?family=Geologica:wght@700&amp;family=Poppins:wght@400;500;600;700')
    expect(head.replace(conditional![0], '')).not.toContain('fonts.googleapis')
    expect(html).toContain("font-family:Poppins, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif")
  })

  it('recuperação aponta para /reset-password do frontend com o token e a validade da RN-07', () => {
    const { html, text } = passwordRecoveryEmail({ token, expiresInMinutes: 10 })
    const url = `https://app.exemplo.test/reset-password?token=${encodeURIComponent(token)}`

    expect(html).toContain(`href="${url}"`)
    expect(text).toContain(url)
    for (const body of [html, text]) expect(body).toContain('10 minutos')
  })

  it('escapa o token no link', () => {
    const { html } = passwordRecoveryEmail({ token: '"><script>', expiresInMinutes: 10 })

    expect(html).not.toContain('"><script>')
    expect(html).toContain('token=%22%3E%3Cscript%3E')
  })

  it.each(Object.entries(all))('%s termina no botão, sem texto abaixo dele', (_, render) => {
    const { html } = render()
    const card = html.slice(0, html.indexOf('Este é um e-mail automático'))
    const afterButton = card.slice(card.lastIndexOf('target="_blank"'))

    expect(card).toContain('target="_blank"')
    expect(afterButton.match(/<a /g)).toBeNull()
    expect(afterButton.match(/<p /g)?.length ?? 0).toBe(1) // só o <p> do rodapé
  })

  it('links dos botões apontam para as rotas do frontend', () => {
    expect(managerRejectedEmail().html).toContain('href="https://app.exemplo.test/app/solicitar-gestor"')
    expect(passwordChangedEmail().html).toContain('href="https://app.exemplo.test/sign-in"')
    expect(welcomeEmail().html).toContain('href="https://app.exemplo.test/app"')
    expect(managerApprovedEmail().html).toContain('href="https://app.exemplo.test/admin"')
    expect(accountClosedEmail().html).toContain('href="https://app.exemplo.test/"')
  })

  it('boas-vindas não promete guardar os lances para sempre (RN-01: 7 dias)', () => {
    const { html } = welcomeEmail()

    expect(html).toContain('7 dias')
    expect(html).not.toContain('24/7')
    expect(html).toContain('Na hora')
  })

  it('com EMAIL_SUPPORT exibe o link de suporte', () => {
    for (const render of [passwordChangedEmail, managerApprovedEmail, managerRejectedEmail]) {
      const { html, text } = render()
      expect(html).toContain('href="mailto:suporte@exemplo.test"')
      expect(text).toContain('suporte@exemplo.test')
    }
  })

  it('sem EMAIL_SUPPORT omite o suporte e usa a orientação alternativa quando existe', () => {
    vi.stubEnv('EMAIL_SUPPORT', '')

    for (const render of Object.values(all)) expect(render().html).not.toContain('mailto:')
    expect(passwordChangedEmail().html).toContain('Esqueci minha senha')
    expect(managerRejectedEmail().text).toContain('enviar uma nova solicitação')
    expect(managerApprovedEmail().html).not.toContain('Precisa de ajuda?')
  })

  it('usa o frontend local quando BETTER_AUTH_URL não está definida', () => {
    vi.stubEnv('BETTER_AUTH_URL', '')

    expect(welcomeEmail().html).toContain('href="http://localhost:5173/app"')
  })
})

describe('escapeHtml', () => {
  it('escapa os caracteres especiais de HTML', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  })
})
