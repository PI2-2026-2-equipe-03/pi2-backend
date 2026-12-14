import fp from 'fastify-plugin'
import { deleteQueuedObjects } from '../services/object-deletion.js'
import { deleteStoredMedia, expireReplays } from '../services/replay-retention.js'

export default fp(async app => {
  if (process.env.VERCEL) {
    app.log.info('Retenção de mídias será executada pelo agendamento da Vercel')
    return
  }

  let running: Promise<unknown> | undefined

  const run = () => {
    if (!running) {
      running = expireReplays(app.pg)
        .then(() => deleteStoredMedia(app.pg))
        .catch(error => {
          app.log.error(error, 'Falha na retenção de mídias; pendências preservadas para nova tentativa')
        })
        .then(() => deleteQueuedObjects(app.pg))
        .catch(error => {
          app.log.error(error, 'Falha na exclusão de objetos; pendências preservadas para nova tentativa')
        })
        .finally(() => {
          running = undefined
        })
    }

    return running
  }

  const timer = setInterval(run, 24 * 60 * 60 * 1000)
  timer.unref()

  app.addHook('onReady', async () => {
    await run()
  })

  app.addHook('onClose', async () => {
    clearInterval(timer)
    await running
  })
})
