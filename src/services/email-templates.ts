// Templates dos e-mails transacionais: funções puras que retornam assunto e corpo em HTML e texto puro.

export type EmailContent = { subject: string; html: string; text: string }

/** E-mail de recuperação de senha (RN-07): código de uso único com validade em minutos. */
export function passwordRecoveryEmail({ code, expiresInMinutes }: { code: string; expiresInMinutes: number }): EmailContent {
  const subject = 'Recuperação de senha - Repeteco'
  const text = [
    'Recebemos uma solicitação para redefinir a senha da sua conta no Repeteco.',
    '',
    `Seu código de recuperação: ${code}`,
    '',
    `O código é válido por ${expiresInMinutes} minutos e pode ser usado uma única vez.`,
    'Se você não fez essa solicitação, ignore este e-mail. Sua senha continua a mesma.',
  ].join('\n')
  const html = `<!doctype html>
<html lang="pt-BR">
  <body style="font-family: Arial, sans-serif; color: #1f2937;">
    <p>Recebemos uma solicitação para redefinir a senha da sua conta no Repeteco.</p>
    <p>Seu código de recuperação:</p>
    <p style="font-size: 20px; font-weight: bold; letter-spacing: 1px;">${code}</p>
    <p>O código é válido por <strong>${expiresInMinutes} minutos</strong> e pode ser usado uma única vez.</p>
    <p>Se você não fez essa solicitação, ignore este e-mail. Sua senha continua a mesma.</p>
  </body>
</html>`
  return { subject, html, text }
}
