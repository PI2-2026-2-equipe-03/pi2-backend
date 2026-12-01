// Blocos reutilizáveis dos e-mails transacionais (design system do app, docs/kt: seção 11.3).
// Compatibilidade com Gmail, Outlook e Apple Mail: tabelas e estilos inline. Nada de flex/grid, ícones de fonte
// ou SVG. O único <style> é o RESPONSIVE_CSS (só @media, com classes em-*): o layout inline já é fluido e
// funciona sozinho; a media query apenas ajusta espaçamentos e empilha blocos em telas estreitas nos clientes
// que a suportam (Apple Mail, Gmail, Samsung, Outlook mobile). Quem ignora mantém o layout inline.
// Fontes: Poppins/Geologica vêm do Google Fonts, que Apple Mail, Outlook para Mac, Samsung Mail e Thunderbird
// carregam; Gmail ignora e usa o fallback do sistema. O link fica escondido do Outlook para Windows (mso), que
// cairia em Times New Roman ao não conseguir carregar a fonte web.
const FONTS_URL = 'https://fonts.googleapis.com/css2?family=Geologica:wght@700&amp;family=Poppins:wght@400;500;600;700&amp;display=swap'

// Telas de até 480px (celulares): menos respiro nas bordas, título menor, destaques empilhados e botão em largura total.
const RESPONSIVE_CSS = `@media only screen and (max-width:480px) {
  .em-outer { padding:16px 8px !important; }
  .em-card { padding:28px 20px !important; }
  .em-brand { margin-bottom:24px !important; }
  .em-h1 { font-size:22px !important; line-height:30px !important; }
  .em-box { padding:16px 18px !important; }
  .em-stat { display:block !important; width:100% !important; padding:4px 0 !important; }
  .em-btn { width:100% !important; }
  .em-btn-link { display:block !important; padding:14px 16px !important; }
}`

const color = {
  primary: '#103a9e',
  background: '#f7f9fc',
  card: '#ffffff',
  muted: '#f8fafc',
  border: '#e2e8f0',
  title: '#1e293b',
  body: '#444652',
  subtle: '#64748b',
}
const font = "Poppins, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
const displayFont = "Geologica, Poppins, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"

export type EmailContent = { subject: string; html: string; text: string }

export function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** Endereços usados nos e-mails: frontend (BETTER_AUTH_URL, a origem pública vista pelo browser) e suporte opcional. */
export function emailBrand() {
  const appUrl = (process.env.BETTER_AUTH_URL || 'http://localhost:5173').replace(/\/+$/, '')
  return { appUrl, logoUrl: `${appUrl}/icon-192.png`, supportEmail: process.env.EMAIL_SUPPORT?.trim() || null }
}

export const appLink = (path: string) => `${emailBrand().appUrl}${path}`

export function heading(text: string) {
  return `<h1 class="em-h1" style="margin:0 0 16px 0;font-family:${displayFont};font-size:26px;line-height:34px;font-weight:700;letter-spacing:-0.5px;color:${color.primary};">${escapeHtml(text)}</h1>`
}

/** Parágrafo; `html` já deve estar escapado (use escapeHtml em dados variáveis). */
export function paragraph(html: string, options: { align?: 'justify' | 'left' | 'center'; muted?: boolean } = {}) {
  const style = options.muted ? `font-size:13px;line-height:20px;color:${color.subtle};` : `font-size:15px;line-height:24px;color:${color.body};`
  return `<p style="margin:0 0 16px 0;font-family:${font};${style}text-align:${options.align ?? 'justify'};">${html}</p>`
}

export const strong = (text: string) => `<strong style="color:${color.title};font-weight:600;">${escapeHtml(text)}</strong>`

/**
 * Botão "à prova de Outlook": a cor de fundo fica na célula da tabela, não só no link.
 * Padrão dos templates: é sempre o último bloco do corpo, sem texto abaixo dele.
 */
export function button(label: string, href: string) {
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%"><tr><td align="center" style="padding:8px 0 0 0;">
<table class="em-btn" role="presentation" border="0" cellpadding="0" cellspacing="0"><tr><td align="center" bgcolor="${color.primary}" style="border-radius:10px;background-color:${color.primary};">
<a class="em-btn-link" href="${escapeHtml(href)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${font};font-size:15px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(label)}</a>
</td></tr></table></td></tr></table>`
}

/** Caixa de destaque com título opcional; `bodyHtml` já deve estar escapado. */
export function infoBox(bodyHtml: string, title?: string) {
  const titleHtml = title
    ? `<p style="margin:0 0 6px 0;font-family:${font};font-size:14px;line-height:20px;font-weight:600;color:${color.title};">${escapeHtml(title)}</p>`
    : ''
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 24px 0;"><tr>
<td class="em-box" bgcolor="${color.muted}" style="background-color:${color.muted};border:1px solid ${color.border};border-radius:10px;padding:20px 24px;">${titleHtml}
<p style="margin:0;font-family:${font};font-size:13px;line-height:21px;color:${color.body};text-align:justify;">${bodyHtml}</p></td></tr></table>`
}

/** Caixa de ajuda com link para o suporte; sem EMAIL_SUPPORT, usa o texto alternativo (ou some). */
export function supportBox(title: string, text: string, fallbackText?: string) {
  const { supportEmail } = emailBrand()
  if (!supportEmail) return fallbackText ? infoBox(escapeHtml(fallbackText), title) : ''
  const link = `<a href="mailto:${escapeHtml(supportEmail)}" style="font-weight:600;color:${color.primary};text-decoration:none;">Falar com o suporte &rarr;</a>`
  return infoBox(`${escapeHtml(text)}<br><br>${link}`, title)
}

export function supportText(text: string, fallbackText?: string) {
  const { supportEmail } = emailBrand()
  if (!supportEmail) return fallbackText ?? ''
  return `${text} Fale com o suporte: ${supportEmail}`
}

/** Lista numerada (01, 02...) de itens com título e descrição, direto sobre o cartão (sem caixa de fundo). */
export function numberedList(title: string, items: { title: string; description: string }[]) {
  const rows = items.map((item, index) => `<tr><td style="padding:0 0 12px 0;">
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="${color.card}" style="background-color:${color.card};border:1px solid ${color.border};border-radius:8px;"><tr>
<td width="44" valign="middle" style="padding:12px 0 12px 16px;"><table role="presentation" border="0" cellpadding="0" cellspacing="0"><tr><td width="36" height="36" align="center" valign="middle" bgcolor="${color.primary}" style="width:36px;height:36px;border-radius:8px;background-color:${color.primary};font-family:${font};font-size:14px;font-weight:700;color:#ffffff;">${String(index + 1).padStart(2, '0')}</td></tr></table></td>
<td valign="middle" style="padding:12px 16px;"><p style="margin:0;font-family:${font};font-size:14px;line-height:20px;font-weight:600;color:${color.title};">${escapeHtml(item.title)}</p>
<p style="margin:2px 0 0 0;font-family:${font};font-size:13px;line-height:19px;color:${color.subtle};">${escapeHtml(item.description)}</p></td>
</tr></table></td></tr>`).join('')
  return `<p style="margin:0 0 12px 0;font-family:${displayFont};font-size:15px;line-height:20px;font-weight:600;color:${color.title};">${escapeHtml(title)}</p>
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 12px 0;">${rows}</table>`
}

/** Linha de destaques (ex.: Na hora | Fácil | 7 dias), direto sobre o cartão (sem caixa de fundo). */
export function statRow(stats: { value: string; label: string }[]) {
  const width = `${(100 / stats.length).toFixed(2)}%`
  const cells = stats.map(stat => `<td class="em-stat" width="${width}" align="center" valign="top" style="padding:4px;">
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="${color.card}" style="background-color:${color.card};border:1px solid ${color.border};border-radius:8px;"><tr><td align="center" style="padding:12px 8px;">
<p style="margin:0 0 2px 0;font-family:${displayFont};font-size:20px;line-height:26px;font-weight:700;color:${color.primary};">${escapeHtml(stat.value)}</p>
<p style="margin:0;font-family:${font};font-size:12px;line-height:16px;font-weight:500;color:${color.subtle};">${escapeHtml(stat.label)}</p>
</td></tr></table></td>`).join('')
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 20px 0;"><tr>${cells}</tr></table>`
}

/** Estrutura completa: fundo, cartão de 600px, cabeçalho com a marca e rodapé padrão. */
export function layout({ title, preheader, body }: { title: string; preheader: string; body: string }) {
  const { logoUrl } = emailBrand()
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(title)}</title>
<!--[if !mso]><!-->
<link href="${FONTS_URL}" rel="stylesheet">
<!--<![endif]-->
<style>
${RESPONSIVE_CSS}
</style>
</head>
<body style="margin:0;padding:0;background-color:${color.background};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(preheader)}</div>
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="${color.background}" style="background-color:${color.background};"><tr><td class="em-outer" align="center" style="padding:32px 16px;">
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="600" style="width:100%;max-width:600px;">
<tr><td class="em-card" bgcolor="${color.card}" style="background-color:${color.card};border:1px solid ${color.border};border-radius:10px;padding:36px 32px;">
<table class="em-brand" role="presentation" border="0" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto 28px auto;"><tr>
<td valign="middle" style="padding-right:10px;"><img src="${escapeHtml(logoUrl)}" alt="" width="40" height="40" style="display:block;width:40px;height:40px;border:0;border-radius:8px;"></td>
<td valign="middle" style="font-family:${displayFont};font-size:26px;line-height:30px;font-weight:700;letter-spacing:-0.5px;color:${color.primary};">repeteco</td>
</tr></table>
${body}
</td></tr>
<tr><td align="center" style="padding:24px 16px 0 16px;">
<p style="margin:0;font-family:${font};font-size:12px;line-height:18px;color:${color.subtle};text-align:center;">Este é um e-mail automático, por favor não responda.<br>&copy; repeteco - Replays de Beach Arena.</p>
</td></tr>
</table></td></tr></table>
</body>
</html>`
}

/** Versão em texto puro: junta blocos com linha em branco e acrescenta o rodapé padrão. */
export function plainText(blocks: (string | false | null | undefined)[]) {
  return [...blocks.filter(Boolean), 'Este é um e-mail automático, por favor não responda.\n© repeteco - Replays de Beach Arena.'].join('\n\n')
}
