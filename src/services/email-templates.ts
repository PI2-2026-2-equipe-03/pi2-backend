// Templates dos e-mails transacionais: funções que retornam assunto e corpo em HTML e texto puro.
// A estrutura e os blocos visuais ficam em email-layout.ts. Ao criar um template, adicione dados de exemplo
// em src/scripts/preview-emails.ts para validá-lo no Mailpit.
// Tom: direto e próximo, como uma conversa; linguagem neutra em gênero; sem jargão de marketing.
import {
  appLink, button, escapeHtml, heading, infoBox, layout, numberedList, paragraph, plainText, statRow, strong,
  supportBox, supportText,
} from './email-layout.js'
import type { EmailContent } from './email-layout.js'

export type { EmailContent }

/** Recuperação de senha (RN-07): link de uso único para a tela /reset-password do frontend. */
export function passwordRecoveryEmail({ token, expiresInMinutes }: { token: string; expiresInMinutes: number }): EmailContent {
  const resetUrl = appLink(`/reset-password?token=${encodeURIComponent(token)}`)
  const intro = 'Recebemos um pedido para redefinir a senha da sua conta na repeteco. Para criar uma senha nova, é só usar o botão no fim deste e-mail.'
  const warning = `O link vale por ${expiresInMinutes} minutos e só funciona uma vez. Se não foi você que pediu, pode ignorar este e-mail: sua senha continua a mesma.`
  return {
    subject: 'Redefinição de senha - repeteco',
    html: layout({
      title: 'Redefinição de senha',
      preheader: `Crie uma senha nova. O link vale por ${expiresInMinutes} minutos.`,
      body: [
        heading('Esqueceu a senha? Acontece!'),
        paragraph(escapeHtml(intro)),
        infoBox(escapeHtml(warning), 'Importante'),
        button('Criar nova senha', resetUrl),
      ].join('\n'),
    }),
    text: plainText([
      'Esqueceu a senha? Acontece!',
      intro,
      `Importante: ${warning}`,
      `Criar nova senha: ${resetUrl}`,
    ]),
  }
}

/** Aviso de senha alterada, com orientação caso a alteração não tenha sido feita pelo titular. */
export function passwordChangedEmail(): EmailContent {
  const intro = 'A senha da sua conta na repeteco acabou de ser alterada. Se foi você, está tudo certo e não precisa fazer mais nada.'
  const notYou = 'Fale com o nosso suporte o quanto antes para protegermos a sua conta.'
  const notYouFallback = 'Redefina sua senha agora mesmo pela opção "Esqueci minha senha", na tela de login.'
  const loginUrl = appLink('/sign-in')
  return {
    subject: 'Sua senha foi alterada - repeteco',
    html: layout({
      title: 'Senha alterada',
      preheader: 'Se foi você, está tudo certo. Se não foi, veja o que fazer.',
      body: [
        heading('Sua senha foi alterada'),
        paragraph(escapeHtml(intro)),
        supportBox('Não foi você?', notYou, notYouFallback),
        button('Entrar na repeteco', loginUrl),
      ].join('\n'),
    }),
    text: plainText([
      'Sua senha foi alterada',
      intro,
      `Não foi você? ${supportText(notYou, notYouFallback)}`,
      `Entrar na repeteco: ${loginUrl}`,
    ]),
  }
}

/** Boas-vindas após o cadastro. */
export function welcomeEmail(): EmailContent {
  const intro = 'Sua conta está pronta. A partir de agora, aquele lance bonito que você fez na quadra não fica só na memória.'
  const highlight = 'Terminou a partida? É só procurar o seu replay, baixar o vídeo e mandar para quem jogou com você.'
  // RN-01: os vídeos ficam disponíveis por 7 dias.
  const stats = [
    { value: 'Na hora', label: 'Replay pronto após o lance' },
    { value: 'Fácil', label: 'De baixar e compartilhar' },
    { value: '7 dias', label: 'Para baixar seus lances' },
  ]
  const appUrl = appLink('/app')
  return {
    subject: 'Que bom ter você na repeteco!',
    html: layout({
      title: 'Boas-vindas à repeteco',
      preheader: 'Sua conta está pronta. Bora pra quadra?',
      body: [
        heading('Que bom ter você por aqui!'),
        paragraph(`Sua conta está pronta. A partir de agora, aquele ${strong('lance bonito')} que você fez na quadra não fica só na memória.`),
        paragraph(escapeHtml(highlight)),
        statRow(stats),
        button('Acessar minha conta', appUrl),
      ].join('\n'),
    }),
    text: plainText([
      'Que bom ter você por aqui!',
      intro,
      highlight,
      stats.map(stat => `${stat.value}: ${stat.label}`).join('\n'),
      `Acessar minha conta: ${appUrl}`,
    ]),
  }
}

/** Solicitação de gestor aprovada pelo administrador (RF-13). */
export function managerApprovedEmail(): EmailContent {
  const intro = 'Boa notícia: a sua arena já faz parte da repeteco. A partir de agora, quem joga nas suas quadras pode salvar e rever os melhores lances de cada partida.'
  const items = [
    { title: 'Cadastre suas quadras', description: 'Inclua no painel as quadras da sua arena.' },
    { title: 'Conecte as câmeras', description: 'Vincule uma câmera a cada quadra para gravar os replays.' },
    { title: 'Acompanhe as métricas', description: 'Veja como as suas quadras estão usando a repeteco.' },
  ]
  const help = 'Ficou com alguma dúvida para configurar a primeira quadra? Fale com o nosso suporte que a gente ajuda.'
  const panelUrl = appLink('/admin')
  return {
    subject: 'Seu cadastro de gestor foi aprovado - repeteco',
    html: layout({
      title: 'Cadastro de gestor aprovado',
      preheader: 'Sua arena já faz parte da repeteco. Veja por onde começar.',
      body: [
        heading('Seu cadastro foi aprovado!'),
        paragraph(escapeHtml(intro)),
        numberedList('Por onde começar:', items),
        supportBox('Precisa de ajuda?', help),
        button('Acessar o painel', panelUrl),
      ].join('\n'),
    }),
    text: plainText([
      'Seu cadastro foi aprovado!',
      intro,
      ['Por onde começar:', ...items.map((item, i) => `${i + 1}. ${item.title}: ${item.description}`)].join('\n'),
      supportText(help),
      `Acessar o painel: ${panelUrl}`,
    ]),
  }
}

/** Solicitação de gestor recusada pelo administrador (RF-13). */
export function managerRejectedEmail(): EmailContent {
  const greeting = 'Obrigado pelo interesse em trazer a sua arena para a repeteco.'
  const reason = 'Analisamos a sua solicitação de cadastro como gestor, mas não conseguimos aprová-la desta vez. Normalmente isso acontece quando falta alguma informação da arena ou quando algum dado não pôde ser confirmado.'
  const help = 'Se quiser entender melhor o que aconteceu, fale com o nosso suporte. Você também pode revisar os dados da arena e enviar uma nova solicitação.'
  const helpFallback = 'Você pode revisar os dados da arena e enviar uma nova solicitação quando quiser.'
  const requestUrl = appLink('/app/solicitar-gestor')
  return {
    subject: 'Sobre o seu cadastro de gestor - repeteco',
    html: layout({
      title: 'Sobre o seu cadastro de gestor',
      preheader: 'Não conseguimos aprovar a sua solicitação desta vez. Veja como tentar de novo.',
      body: [
        heading('Sobre o seu cadastro de gestor'),
        paragraph(escapeHtml(greeting)),
        paragraph(escapeHtml(reason)),
        supportBox('Quer tentar de novo?', help, helpFallback),
        button('Revisar minha solicitação', requestUrl),
      ].join('\n'),
    }),
    text: plainText([
      'Sobre o seu cadastro de gestor',
      greeting,
      reason,
      `Quer tentar de novo? ${supportText(help, helpFallback)}`,
      `Revisar minha solicitação: ${requestUrl}`,
    ]),
  }
}

/** Confirmação de encerramento da conta. */
export function accountClosedEmail(): EmailContent {
  const intro = 'Como você pediu, encerramos a sua conta na repeteco e desativamos o seu acesso.'
  const thanks = 'Obrigado por cada partida e por cada replay que você compartilhou com a gente.'
  const comeBack = 'Se um dia quiser voltar, a repeteco vai estar por aqui.'
  const siteUrl = appLink('/')
  return {
    subject: 'Sua conta foi encerrada - repeteco',
    html: layout({
      title: 'Conta encerrada',
      preheader: 'Confirmamos o encerramento da sua conta. Obrigado por jogar com a gente.',
      body: [
        heading('Sua conta foi encerrada'),
        paragraph(escapeHtml(intro)),
        paragraph(escapeHtml(thanks)),
        infoBox(escapeHtml(comeBack), 'Até a próxima partida'),
        button('Ir para o site', siteUrl),
      ].join('\n'),
    }),
    text: plainText([
      'Sua conta foi encerrada',
      intro,
      thanks,
      `Até a próxima partida. ${comeBack}`,
      `Ir para o site: ${siteUrl}`,
    ]),
  }
}
