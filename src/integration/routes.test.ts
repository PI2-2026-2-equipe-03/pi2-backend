import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Pool } from 'pg'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { applyDatabaseScripts } from './database-setup.js'
import type { FastifyInstance } from 'fastify'
import type { MockInstance } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// SESSION_EXPIRES_IN é lido com import dinâmico dentro do teste: um import de
// módulo inicializaria os pools de lib/auth.js antes de beforeAll sobrescrever
// DATABASE_URL, e o Better Auth gravaria no banco de dev em vez do banco de teste.

if (!process.env.TEST_DATABASE_URL) throw new Error('Defina TEST_DATABASE_URL apontando para um PostgreSQL local com permissão CREATEDB. A suíte cria e remove um banco exclusivo.')
const adminPool = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
const databaseName = `b302_test_${randomUUID().replaceAll('-', '')}`
const databaseUrl = new URL(process.env.TEST_DATABASE_URL)
databaseUrl.pathname = '/' + databaseName
// E-mail: SMTP fictício e envio substituído por vi.spyOn; as mensagens enviadas ficam em `deliveries`.
const smtpEnv = { SMTP_HOST: 'smtp.test.invalid', SMTP_PORT: '465', SMTP_USER: 'test', SMTP_PASS: 'test', EMAIL_FROM: 'Repeteco <teste@b302.example>' }
type Delivery = { to: string; subject: string; html: string; text: string; token: string | null }
const deliveries: Delivery[] = []
// O e-mail de recuperação leva o token no link /reset-password?token=...
const recoveryToken = (text: string) => { const match = text.match(/token=(\S+)/); return match ? decodeURIComponent(match[1]!) : null }
let sendEmail: MockInstance
const changedNotices = (to: string) => deliveries.filter(message => message.to === to && message.subject.includes('senha foi alterada')).length
// Credenciais fictícias: as operações do storage são substituídas por vi.spyOn nos testes.
const s3Env = { S3_ENDPOINT: 'https://r2.test.invalid', S3_PRIVATE_BUCKET: 'replays-test', S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test' }
const clearS3Env = () => { for (const key of Object.keys(s3Env)) delete process.env[key] }
let app: FastifyInstance
let db: Pool
let closeAuth: () => Promise<void>
let manager: { id: string; token: string }
let user: { id: string; token: string }
let admin: { id: string; token: string }
let courtId: string
let arenaId: string
let availableId: string
let expiredId: string
let pendingId: string
let createdId: string
const bearer = (token: string) => ({ authorization: `Bearer ${token}` })
const password = 'Teste@2026Seguro'

async function account(name: string, phone: string) {
    const email = `${name}@b302.example`
    const signup = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { name, email, phone, password } })
    expect(signup.statusCode, signup.body).toBe(201)
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } })
    expect(login.statusCode, login.body).toBe(200)
    return { id: signup.json().id as string, token: login.json().token as string }
}

beforeAll(async () => {
    // A suíte não depende do .env de dev: ambiente de teste fixo e sem credenciais reais do R2.
    // Quem precisa de storage aplica o s3Env fictício e substitui as operações com vi.spyOn.
    process.env.NODE_ENV = 'test'
    clearS3Env()
    Object.assign(process.env, smtpEnv)
    delete process.env.EMAIL_SUPPORT
    const { email } = await import('../services/email.js')
    sendEmail = vi.spyOn(email, 'send').mockImplementation(async message => {
        deliveries.push({ ...message, token: recoveryToken(message.text) })
        return { id: `teste-${deliveries.length}` }
    })
    await adminPool.query(`CREATE DATABASE "${databaseName}"`)
    db = new Pool({ connectionString: databaseUrl.toString() })
    await applyDatabaseScripts(db)
    process.env.DATABASE_URL = databaseUrl.toString()
    process.env.BETTER_AUTH_URL = 'http://localhost:3000'
    process.env.BETTER_AUTH_SECRET = randomUUID() + randomUUID()

    const auth = await import('../lib/auth.js')

    closeAuth = async () => { await auth.authPool.end(); await auth.authLockPool.end() }
    app = (await import('../application.js')).app
    await app.ready()
    manager = await account('gestor', '85911112222')
    user = await account('atleta', '85911113333')
    admin = await account('administrador', '85911114444')
    await db.query(`INSERT INTO gestor_arena(id_usuario,razao_social,cpf,endereco)
    SELECT id_usuario,'Arena B302','12345678901','Rua Teste' FROM usuario_auth WHERE id_auth=$1`, [manager.id])
    await db.query(`INSERT INTO administrador(id_usuario) SELECT id_usuario FROM usuario_auth WHERE id_auth=$1`, [admin.id])
    const arena = await db.query(`INSERT INTO arena(id_gestor,nome,cidade,endereco) SELECT id_usuario,'Arena B302','Fortaleza','Rua Teste' FROM usuario_auth WHERE id_auth=$1 RETURNING id_arena`, [manager.id])
    arenaId = arena.rows[0].id_arena
    courtId = (await db.query(`INSERT INTO quadra(id_arena,nome) VALUES($1,'Quadra B302') RETURNING id_quadra`, [arenaId])).rows[0].id_quadra
    const replays = await db.query(`INSERT INTO replay(id_quadra,arquivo_url,data_geracao,hora_geracao,status,criado_em,expira_em)
    VALUES ($1,'https://example.com/real-db-fixture.mp4',CURRENT_DATE,'14:15','disponivel',now()-INTERVAL '2 days',now()+INTERVAL '5 days'),
    ($1,'https://example.com/expired.mp4',CURRENT_DATE,'14:16','disponivel',now()-INTERVAL '8 days',now()-INTERVAL '1 day'),
    ($1,NULL,CURRENT_DATE,'14:17','pendente',now()-INTERVAL '2 days',now()+INTERVAL '5 days') RETURNING id_replay`, [courtId])
        ;[availableId, expiredId, pendingId] = replays.rows.map(row => row.id_replay)
})

afterAll(async () => {
    if (app) await app.close()
    if (closeAuth) await closeAuth()
    if (db) await db.end()
    await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}"`)
    await adminPool.end()
})

describe('B3-02 — rotas com PostgreSQL real, sem mock', () => {
    it('persiste identidade, hash e vínculo de cadastro, sem senha na resposta', async () => {
        const result = await db.query(`SELECT u.telefone,a.password FROM usuario u JOIN usuario_auth ua ON ua.id_usuario=u.id_usuario JOIN account a ON a."userId"=ua.id_auth WHERE ua.id_auth=$1`, [manager.id])
        expect(result.rows[0].telefone).toBe('85911112222')
        expect(result.rows[0].password).toBeTruthy()
        expect(result.rows[0].password).not.toBe(password)
    })
    it('retorna 400 para cadastro ausente e JSON malformado', async () => {
        expect((await app.inject({ method: 'POST', url: '/api/auth/register', payload: {} })).statusCode).toBe(400)
        expect((await app.inject({ method: 'POST', url: '/api/auth/register', payload: '{', headers: { 'content-type': 'application/json' } })).statusCode).toBe(400)
    })
    it('rejeita senha fraca com 422 e mensagens compreensíveis', async () => {
        const response = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Teste', email: 'novo@example.com', phone: '85988889999', password: 'senha123' } })
        expect(response.statusCode).toBe(422)
        expect(response.json().error.message).toContain('maiúscula')
    })
    it('rejeita e-mail duplicado normalizado e telefone duplicado formatado com 409', async () => {
        for (const payload of [
            { name: 'Duplicado', email: ' GESTOR@b302.example ', phone: '85911119999', password },
            { name: 'Duplicado', email: 'novo@example.com', phone: '(85) 91111-2222', password },
        ]) expect((await app.inject({ method: 'POST', url: '/api/auth/register', payload })).statusCode).toBe(409)
    })
    it('cadastros concorrentes do mesmo telefone resultam em 201 e 409, sem identidades órfãs', async () => {
        const responses = await Promise.all(['concorrente1', 'concorrente2'].map(name => app.inject({ method: 'POST', url: '/api/auth/register', payload: { name, email: name + '@b302.example', phone: '85999998888', password } })))
        expect(responses.map(item => item.statusCode).sort()).toEqual([201, 409])
        const orphans = await db.query('SELECT 1 FROM "user" u LEFT JOIN usuario_auth ua ON ua.id_auth=u.id WHERE ua.id_auth IS NULL')
        expect(orphans.rowCount).toBe(0)
    })
    it('login inválido retorna 401 e sessão válida informa SESSION_EXPIRES_IN segundos', async () => {
        const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'atleta@b302.example', password: 'SenhaErrada1!' } })
        expect(response.statusCode).toBe(401)
        const valid = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'atleta@b302.example', password } })
        const { SESSION_EXPIRES_IN } = await import('../lib/auth.js')
        expect(valid.json().expiresIn).toBe(SESSION_EXPIRES_IN)
        expect(valid.json().user.role).toBe('USER')
    })
    it('preserva signup/login nativos e autenticação por cookie do Better Auth', async () => {
        const response = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: 'gestor@b302.example', password } })
        expect(response.statusCode, response.body).toBe(200)
        const cookie = response.cookies.map(item => `${item.name}=${item.value}`).join('; ')
        expect((await app.inject({ url: '/api/manager/metrics', headers: { cookie } })).statusCode).toBe(200)
    })
   it('retorna perfil, vínculos e permissões do usuário autenticado', async () => {
    const adminResponse = await app.inject({
        url: '/api/me',
        headers: bearer(admin.token),
    })

    const managerResponse = await app.inject({
        url: '/api/me',
        headers: bearer(manager.token),
    })

    const userResponse = await app.inject({
        url: '/api/me',
        headers: bearer(user.token),
    })

    expect(adminResponse.statusCode, adminResponse.body).toBe(200)
    expect(managerResponse.statusCode, managerResponse.body).toBe(200)
    expect(userResponse.statusCode, userResponse.body).toBe(200)

    const adminData = adminResponse.json().data
    const managerData = managerResponse.json().data
    const userData = userResponse.json().data

    // Identificação e perfil.
    expect(adminData).toMatchObject({
        id: admin.id,
        role: 'ADM',
        managerId: null,
        arenaIds: [],
    })

    expect(managerData).toMatchObject({
        id: manager.id,
        role: 'CLI',
        managerId: managerData.userId,
        arenaIds: [arenaId],
    })

    expect(userData).toMatchObject({
        id: user.id,
        role: 'USR',
        managerId: null,
        arenaIds: [],
    })

    // Todos os perfis recebem a estrutura de permissões.
    for (const data of [adminData, managerData, userData]) {
        expect(data.userId).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        )

        expect(data.permissions).toHaveProperty('arenas')
        expect(data.permissions).toHaveProperty('courts')
        expect(data.permissions).toHaveProperty('cameras')
        expect(data.permissions).toHaveProperty('sponsors')
        expect(data.permissions).toHaveProperty('replays')
        expect(data.permissions).toHaveProperty('management')
    }

    // Administrador: acesso administrativo, sem vínculo de gestor.
    expect(adminData.permissions.arenas.create).toEqual({
        allowed: true,
        scope: 'all',
    })

    expect(adminData.permissions.management.adminMetrics).toEqual({
        allowed: true,
        scope: 'all',
    })

    // Gestor: acesso restrito aos próprios recursos.
    expect(managerData.permissions.arenas.create).toEqual({
        allowed: true,
        scope: 'own',
    })

    expect(managerData.permissions.management.managerMetrics).toEqual({
        allowed: true,
        scope: 'own',
    })

    // Usuário comum: sem acesso administrativo ou de gestão.
    expect(userData.permissions.arenas.create).toEqual({
        allowed: false,
        scope: 'none',
    })

    expect(userData.permissions.management.adminMetrics).toEqual({
        allowed: false,
        scope: 'none',
    })

    // Todos os autenticados podem consultar replays disponíveis.
    for (const data of [adminData, managerData, userData]) {
        expect(data.permissions.replays.read).toEqual({
            allowed: true,
            scope: 'all',
        })
    }
})
    it('protege todas as rotas privadas com 401', async () => {
        for (const [method, url] of [['GET', '/api/me'], ['GET', '/api/admin/metrics'], ['GET', '/api/manager/metrics'], ['POST', '/api/sponsors'], ['POST', '/api/replays'], ['GET', '/api/replays'], ['GET', `/api/replays/${availableId}/download`], ['DELETE', `/api/replays/${availableId}`]] as const) {
            expect((await app.inject({ method, url })).statusCode, url).toBe(401)
        }
    })
    it('lista arenas e quadras com filtros reais e rejeita tipos inválidos', async () => {
        const arenas = await app.inject('/api/arenas?q=B302&cidade=Fortaleza')
        expect(arenas.json().data[0].id).toBe(arenaId)








        // Paginação e metadados
const primeiraPagina = await app.inject(
    '/api/arenas?q=B302&cidade=Fortaleza&page=1&limit=1'
)

expect(primeiraPagina.statusCode).toBe(200)
expect(primeiraPagina.json().data).toHaveLength(1)
expect(primeiraPagina.json().pagination).toMatchObject({
    total: 1,
    totalPages: 1,
    currentPage: 1,
    limit: 1,
})

// Página vazia deve preservar o total encontrado
const paginaVazia = await app.inject(
    '/api/arenas?q=B302&cidade=Fortaleza&page=2&limit=1'
)

expect(paginaVazia.statusCode).toBe(200)
expect(paginaVazia.json().data).toHaveLength(0)
expect(paginaVazia.json().pagination.total).toBe(1)

expect((await app.inject('/api/arenas?page=0')).statusCode).toBe(400)
expect((await app.inject('/api/arenas?limit=101')).statusCode).toBe(400)
        const courts = await app.inject(`/api/courts?arenaId=${arenaId}&disponivel=true`)
        expect(courts.json().data[0].id).toBe(courtId)
        expect((await app.inject('/api/arenas?q[x]=foo')).statusCode).toBe(400)
        expect((await app.inject('/api/courts?disponivel=talvez')).statusCode).toBe(400)
    })
    it('gera códigos de arena únicos no formato ARENA-XXXX e rejeita formatos inválidos', async () => {
        const pattern = /^ARENA-[2-9A-HJ-NP-Z]{4}$/
        const arenas = await app.inject('/api/arenas?q=B302')
        expect(arenas.json().data[0].codigo).toMatch(pattern)
        // Arenas do seed (preenchidas pela migração) e as criadas nos testes recebem código pelo DEFAULT.
        const { rows } = await db.query('SELECT codigo_arena FROM arena')
        expect(rows.every(row => pattern.test(row.codigo_arena))).toBe(true)
        expect(new Set(rows.map(row => row.codigo_arena)).size).toBe(rows.length)
        const generated = (await db.query('SELECT gerar_codigo_arena() AS codigo FROM generate_series(1, 2000)')).rows
        expect(generated.every(row => pattern.test(row.codigo))).toBe(true)
        await expect(db.query(`UPDATE arena SET codigo_arena='ARENA-0O1I' WHERE id_arena=$1`, [arenaId])).rejects.toMatchObject({ code: '23514' })
    })
    it('métricas negam perfis indevidos e retornam agregações reais', async () => {
        expect((await app.inject({ url: '/api/admin/metrics', headers: bearer(manager.token) })).statusCode).toBe(403)
        expect((await app.inject({ url: '/api/manager/metrics', headers: bearer(user.token) })).statusCode).toBe(403)
        const metrics = await app.inject({ url: '/api/admin/metrics', headers: bearer(admin.token) })
        expect(metrics.statusCode, metrics.body).toBe(200)
        // Deriva a contagem esperada do banco (seed + beforeAll), não hardcoda
        const { rows } = await db.query('SELECT count(*)::int AS total FROM quadra')
        expect(metrics.json().totalCourts).toBe(rows[0].total)
        const own = await app.inject({ url: '/api/manager/metrics', headers: bearer(manager.token) })
        expect(own.json().courts).toHaveLength(1)
        expect(own.json().totalReplays).toBe(2)
    })
    it('cria solicitação de gestor com persistência real e valida os dados', async () => {
        const payload = {
            cpf: '52998224725',
            cnpj: '12345678000199',
            companyName: 'Arena Solicitação B404',
            courtQuantity: 2,
            address: {
                street: 'Rua Principal, 100',
                neighborhood: 'Centro',
                zipCode: '60000000',
                city: 'Fortaleza',
                state: 'CE',
            },
        }

        const response = await app.inject({
            method: 'POST',
            url: '/api/manager-requests',
            headers: bearer(user.token),
            payload,
        })

        expect(response.statusCode, response.body).toBe(201)
        expect(response.json().status).toBe('PENDING')

        const id = response.json().id
        createdId = String(id)

        const persisted = await db.query(
            'SELECT * FROM manager_request WHERE id = $1',
            [id],
        )
        expect(persisted.rowCount).toBe(1)
        expect(persisted.rows[0].razao_social).toBe(payload.companyName)

        const duplicate = await app.inject({
            method: 'POST',
            url: '/api/manager-requests',
            headers: bearer(user.token),
            payload: { ...payload, cpf: '11144477735', cnpj: '98765432000199' },
        })
        expect(duplicate.statusCode).toBe(409)

        const invalid = await app.inject({
            method: 'POST',
            url: '/api/manager-requests',
            headers: bearer(user.token),
            payload: { ...payload, cpf: '123' },
        })
        expect(invalid.statusCode).toBe(400)

        const unauthenticated = await app.inject({
            method: 'POST',
            url: '/api/manager-requests',
            payload,
        })
        expect(unauthenticated.statusCode).toBe(401)
    })

    it('admin aprova solicitação e cria gestor; usuário comum não pode analisar', async () => {
        const forbidden = await app.inject({
            method: 'PATCH',
            url: `/api/manager-requests/${createdId}`,
            headers: bearer(user.token),
            payload: { status: 'APPROVED' },
        })
        expect(forbidden.statusCode).toBe(403)

        const response = await app.inject({
            method: 'PATCH',
            url: `/api/manager-requests/${createdId}`,
            headers: bearer(admin.token),
            payload: { status: 'APPROVED' },
        })
        expect(response.statusCode, response.body).toBe(200)
        expect(response.json().status).toBe('APPROVED')

        const persisted = await db.query(
            `SELECT mr.status, mr.analisado_em, ga.id_usuario
       FROM manager_request mr
       JOIN gestor_arena ga ON ga.id_usuario = mr.id_usuario
       WHERE mr.id = $1`,
            [createdId],
        )
        expect(persisted.rowCount).toBe(1)
        expect(persisted.rows[0].status).toBe('APPROVED')
        expect(persisted.rows[0].analisado_em).not.toBeNull()

        // RF-13: o gestor aprovado recebe o e-mail de confirmação.
        const notice = deliveries.at(-1)!
        expect(notice.to).toBe('atleta@b302.example')
        expect(notice.subject).toContain('aprovado')
        expect(notice.html).toContain('href="http://localhost:3000/admin"')

        // Duplo clique: a solicitação já analisada responde 409 e não dispara outro e-mail.
        const sentBefore = deliveries.length
        for (const repeatedStatus of ['APPROVED', 'REJECTED']) {
            const repeated = await app.inject({
                method: 'PATCH',
                url: `/api/manager-requests/${createdId}`,
                headers: bearer(admin.token),
                payload: { status: repeatedStatus },
            })
            expect(repeated.statusCode).toBe(409)
        }
        expect(deliveries).toHaveLength(sentBefore)

        const missing = await app.inject({
            method: 'PATCH',
            url: '/api/manager-requests/999999999',
            headers: bearer(admin.token),
            payload: { status: 'REJECTED' },
        })
        expect(missing.statusCode).toBe(404)
    })
    it('falha no e-mail não desfaz a aprovação, e a recusa envia o aviso de recusa', async () => {
        const request = async (name: string, phone: string, cpf: string) => {
            const requester = await account(name, phone)
            const created = await app.inject({
                method: 'POST', url: '/api/manager-requests', headers: bearer(requester.token),
                payload: { cpf, companyName: `Arena ${name}`, courtQuantity: 1, address: { street: 'Rua Teste, 1', neighborhood: 'Centro', zipCode: '60000000', city: 'Fortaleza', state: 'CE' } },
            })
            expect(created.statusCode, created.body).toBe(201)
            return created.json().id as number
        }
        const analyze = (id: number, status: 'APPROVED' | 'REJECTED') =>
            app.inject({ method: 'PATCH', url: `/api/manager-requests/${id}`, headers: bearer(admin.token), payload: { status } })

        const approvedId = await request('gestorsemaviso', '85911110001', '11144477735')
        sendEmail.mockRejectedValueOnce(new Error('SMTP indisponível'))
        const approved = await analyze(approvedId, 'APPROVED')
        expect(approved.statusCode, approved.body).toBe(200)
        const promoted = await db.query(`SELECT 1 FROM gestor_arena ga JOIN manager_request mr ON mr.id_usuario = ga.id_usuario WHERE mr.id = $1 AND mr.status = 'APPROVED'`, [approvedId])
        expect(promoted.rowCount).toBe(1)

        const rejectedId = await request('gestorrecusado', '85911110002', '39053344705')
        const sentBefore = deliveries.length
        const rejected = await analyze(rejectedId, 'REJECTED')
        expect(rejected.statusCode, rejected.body).toBe(200)
        expect(deliveries).toHaveLength(sentBefore + 1)
        expect(deliveries.at(-1)!.to).toBe('gestorrecusado@b302.example')
        expect(deliveries.at(-1)!.subject).toContain('Sobre o seu cadastro de gestor')
        expect(deliveries.at(-1)!.html).toContain('href="http://localhost:3000/app/solicitar-gestor"')
    })
    it('cadastro envia boas-vindas, e a falha no envio não impede o cadastro', async () => {
        await account('boasvindas', '85911110004')
        const welcome = deliveries.at(-1)!
        expect(welcome.to).toBe('boasvindas@b302.example')
        expect(welcome.subject).toContain('Que bom ter você')

        sendEmail.mockRejectedValueOnce(new Error('SMTP indisponível'))
        await account('semboasvindas', '85911110005')
        const created = await db.query(`SELECT 1 FROM usuario WHERE email = 'semboasvindas@b302.example'`)
        expect(created.rowCount).toBe(1)
    })
    it('cadastra e vincula patrocinador, detecta duplicidade e impede vínculo com quadra alheia', async () => {
        const payload = { name: 'Patrocínio B302', imageUrl: 'https://example.com/logo.png', duration: 10, value: 500, courtIds: [courtId] }
        const response = await app.inject({ method: 'POST', url: '/api/sponsors', headers: bearer(manager.token), payload })
        expect(response.statusCode, response.body).toBe(201)
        const linked = await db.query('SELECT * FROM quadra_patrocinador WHERE id_patrocinador=$1', [response.json().id])
        expect(linked.rows[0].id_quadra).toBe(courtId)
        expect((await app.inject({ method: 'POST', url: '/api/sponsors', headers: bearer(manager.token), payload })).statusCode).toBe(409)
        expect((await app.inject({ method: 'POST', url: '/api/sponsors', headers: bearer(user.token), payload })).statusCode).toBe(403)
        expect((await app.inject({ method: 'POST', url: '/api/sponsors', headers: bearer(manager.token), payload: { ...payload, name: 'Invasor', courtIds: ['40000000-0000-0000-0000-000000000001'] } })).statusCode).toBe(403)
    })
    it('B7-07: patrocinadores só do gestor dono: ADM e USR 403 em todas as rotas, outro gestor 403 no alheio', async () => {
        const created = await app.inject({ method: 'POST', url: '/api/sponsors', headers: bearer(manager.token),
            payload: { name: 'Patrocínio B707', imageUrl: 'https://example.com/logo.png', duration: 10, value: 1500.5, courtIds: [courtId] } })
        expect(created.statusCode, created.body).toBe(201)
        const id = created.json().id as string
        const outro = await account('outro-gestor-b707', '85966670001')
        // 'user' global pode já ter virado gestor em testes anteriores: usa uma conta USR própria.
        const atleta = await account('atleta-b707', '85966670002')
        await db.query(`INSERT INTO gestor_arena(id_usuario,razao_social,cpf,endereco)
            SELECT id_usuario,'Outra Arena B707','12345678955','Rua Outra' FROM usuario_auth WHERE id_auth=$1`, [outro.id])
        const routes = [
            { method: 'GET', url: '/api/sponsors' }, { method: 'GET', url: `/api/sponsors/${id}` },
            { method: 'PATCH', url: `/api/sponsors/${id}`, payload: { name: 'Invasor' } }, { method: 'DELETE', url: `/api/sponsors/${id}` },
            { method: 'POST', url: '/api/sponsors', payload: { name: 'X', imageUrl: 'https://example.com/x.png', duration: 5, value: 1, courtIds: [courtId] } },
        ] as const
        for (const route of routes) for (const who of [admin, atleta]) {
            expect((await app.inject({ ...route, headers: bearer(who.token) })).statusCode, `${route.method} ${route.url} ${who === admin ? 'ADM' : 'USR'}`).toBe(403)
        }
        for (const route of routes.slice(1, 4)) {
            expect((await app.inject({ ...route, headers: bearer(outro.token) })).statusCode, `${route.method} outro gestor`).toBe(403)
        }
        const mine = await app.inject({ url: '/api/sponsors', headers: bearer(manager.token) })
        expect(mine.json().data.map((item: { id: string }) => item.id)).toContain(id)
        expect((await app.inject({ url: '/api/sponsors', headers: bearer(outro.token) })).json().data).toEqual([])
        expect((await app.inject({ url: `/api/sponsors/${id}`, headers: bearer(manager.token) })).json().value).toBe(1500.5)
        expect((await app.inject({ method: 'DELETE', url: `/api/sponsors/${id}`, headers: bearer(manager.token) })).statusCode).toBe(200)
    })
    it('escala do patrocinador: padrão 1, valida o intervalo (0, 1] e pode ser editada', async () => {
        const base = { imageUrl: 'https://example.com/logo.png', duration: 10, value: 100, courtIds: [courtId] }
        const post = (payload: object) => app.inject({ method: 'POST', url: '/api/sponsors', headers: bearer(manager.token), payload })

        const plain = await post({ ...base, name: 'Escala Padrão' })
        expect(plain.statusCode, plain.body).toBe(201)
        expect(plain.json().scale).toBe(1)

        const scaled = await post({ ...base, name: 'Escala Menor', scale: 0.75 })
        expect(scaled.statusCode, scaled.body).toBe(201)
        expect(scaled.json().scale).toBe(0.75)

        for (const scale of [0, -0.5, 1.5, 0.755, '0.5']) {
            expect((await post({ ...base, name: `Escala Inválida ${scale}`, scale })).statusCode).toBe(400)
        }
        expect((await db.query("SELECT 1 FROM patrocinador WHERE nome LIKE 'Escala Inválida%'")).rowCount).toBe(0)

        const url = `/api/sponsors/${scaled.json().id}`
        const patched = await app.inject({ method: 'PATCH', url, headers: bearer(manager.token), payload: { scale: 0.5 } })
        expect(patched.statusCode, patched.body).toBe(200)
        expect(patched.json().scale).toBe(0.5)
        expect((await app.inject({ method: 'PATCH', url, headers: bearer(manager.token), payload: { scale: 2 } })).statusCode).toBe(400)
        expect((await app.inject({ url, headers: bearer(manager.token) })).json().scale).toBe(0.5)

        await db.query('DELETE FROM patrocinador WHERE id_patrocinador = ANY($1::uuid[])', [[plain.json().id, scaled.json().id]])
    })
    it('patrocinador inválido não cria registros parciais', async () => {
        const payload = { name: 'Teste Inválido', imageUrl: 'https://example.com/logo.png', duration: 0, value: -1, courtIds: [courtId] }
        expect((await app.inject({ method: 'POST', url: '/api/sponsors', headers: bearer(manager.token), payload })).statusCode).toBe(400)
        const result = await db.query("SELECT 1 FROM patrocinador WHERE nome='Teste Inválido'")
        expect(result.rowCount).toBe(0)
    })
    it('geração valida UUID, existência, permissão e disponibilidade', async () => {
        for (const [id, status] of [['x', 400], [randomUUID(), 404], ['40000000-0000-0000-0000-000000000001', 403]] as const) {
            expect((await app.inject({ method: 'POST', url: '/api/replays', headers: bearer(manager.token), payload: { courtId: id } })).statusCode).toBe(status)
        }
        await db.query('UPDATE quadra SET disponivel=false WHERE id_quadra=$1', [courtId])
        expect((await app.inject({ method: 'POST', url: '/api/replays', headers: bearer(manager.token), payload: { courtId } })).statusCode).toBe(422)
        await db.query('UPDATE quadra SET disponivel=true WHERE id_quadra=$1', [courtId])
    })
    it('serializa duas capturas concorrentes: uma persiste e outra retorna 409', async () => {
        const responses = await Promise.all([0, 1].map(() => app.inject({ method: 'POST', url: '/api/replays', headers: bearer(manager.token), payload: { courtId } })))
        expect(responses.map(item => item.statusCode).sort()).toEqual([201, 409])
        const response = responses.find(item => item.statusCode === 201)!
        createdId = response.json().data.id
        const replay = (await db.query('SELECT * FROM replay WHERE id_replay=$1', [createdId])).rows[0]
        expect(replay.status).toBe('pendente')
        expect(replay.duracao_segundos).toBe(30)
        expect(replay.expira_em.getTime() - replay.criado_em.getTime()).toBe(168 * 3600_000)
        expect(replay.patrocinadores[0].name).toBe('Patrocínio B302')
    })
    it('rejeita duração arbitrária e filtros/data inválidos', async () => {
        expect((await app.inject({ method: 'POST', url: '/api/replays', headers: bearer(manager.token), payload: { courtId, duration: 60 } })).statusCode).toBe(400)
        for (const filter of ['date=2026-02-30', 'courtId=x', 'time=25:00']) {
            expect((await app.inject({ url: '/api/replays?' + filter, headers: bearer(user.token) })).statusCode).toBe(400)
        }
    })
    it('listagem permite atleta autenticado e filtra expirados/pendentes e horário', async () => {
        const response = await app.inject({ url: `/api/replays?courtId=${courtId}&city=Fortaleza&time=14:15`, headers: bearer(user.token) })
        expect(response.statusCode, response.body).toBe(200)
        expect(response.json().data.map((item: { id: string }) => item.id)).toEqual([availableId])





        // Paginação combinada com filtros de replay
const primeiraPagina = await app.inject({
    url: `/api/replays?courtId=${courtId}&city=Fortaleza&courtName=Quadra%20B302&time=14:15&page=1&limit=1`,
    headers: bearer(user.token),
})

expect(primeiraPagina.statusCode, primeiraPagina.body).toBe(200)
expect(primeiraPagina.json().data).toHaveLength(1)
expect(primeiraPagina.json().data[0].id).toBe(availableId)
expect(primeiraPagina.json().pagination).toMatchObject({
    total: 1,
    totalPages: 1,
    currentPage: 1,
    limit: 1,
})

const paginaVazia = await app.inject({
    url: `/api/replays?courtId=${courtId}&city=Fortaleza&courtName=Quadra%20B302&time=14:15&page=2&limit=1`,
    headers: bearer(user.token),
})

expect(paginaVazia.statusCode).toBe(200)
expect(paginaVazia.json().data).toHaveLength(0)
expect(paginaVazia.json().pagination.total).toBe(1)

expect((await app.inject({
    url: '/api/replays?page=0',
    headers: bearer(user.token),
})).statusCode).toBe(400)

expect((await app.inject({
    url: '/api/replays?limit=101',
    headers: bearer(user.token),
})).statusCode).toBe(400)
    })


    it('detalhes do replay retorna dados persistidos e trata IDs inválidos ou indisponíveis', async () => {
        const response = await app.inject({
            url: `/api/replays/${availableId}`,
            headers: bearer(user.token),
        })

        expect(response.statusCode, response.body).toBe(200)
        expect(response.json().data).toMatchObject({
            id: availableId,
            court: { id: courtId, name: 'Quadra B302' },
            city: 'Fortaleza',
            duration: 30,
            videoUrl: 'https://example.com/real-db-fixture.mp4',
        })
        expect(response.json().data.recordedAt).toBeTruthy()
        expect(response.json().data.expiresAt).toBeTruthy()

        for (const [id, status] of [
            ['invalido', 400],
            [randomUUID(), 404],
            [expiredId, 404],
            [pendingId, 404],
        ] as const) {
            const result = await app.inject({
                url: `/api/replays/${id}`,
                headers: bearer(user.token),
            })
            expect(result.statusCode, `${id}: ${result.body}`).toBe(status)
        }

        expect((await app.inject({
            url: `/api/replays/${availableId}`,
        })).statusCode).toBe(401)
    })


    it('canDelete nos GET reflete quem o DELETE aceitaria', async () => {
        const otherManager = await account('gestorflag', '85911119999')
        await db.query(`INSERT INTO gestor_arena(id_usuario,razao_social,cpf,endereco)
            SELECT id_usuario,'Arena Flag','55566677788','Rua Teste' FROM usuario_auth WHERE id_auth=$1`, [otherManager.id])

        const cases = [
            [manager, true],
            [otherManager, false],
            [user, false],
            [admin, true],
        ] as const

        for (const [who, expected] of cases) {
            const detail = await app.inject({ url: `/api/replays/${availableId}`, headers: bearer(who.token) })
            expect(detail.statusCode, detail.body).toBe(200)
            expect(detail.json().data.canDelete).toBe(expected)

            const list = await app.inject({ url: `/api/replays?courtId=${courtId}`, headers: bearer(who.token) })
            expect(list.statusCode, list.body).toBe(200)
            const item = list.json().data.find((row: { id: string }) => row.id === availableId)
            expect(item.canDelete).toBe(expected)
        }
    })

    it('download diferencia UUID inválido, ausente, expirado e pendente', async () => {
        for (const [id, status] of [['x', 400], [randomUUID(), 404], [expiredId, 404], [pendingId, 422]] as const) {
            expect((await app.inject({ url: `/api/replays/${id}/download`, headers: bearer(user.token) })).statusCode).toBe(status)
        }
    })
    it('download real consulta URL persistida e registra evento para as métricas', async () => {
        const response = await app.inject({ url: `/api/replays/${availableId}/download`, headers: bearer(user.token) })
        expect(response.statusCode, response.body).toBe(200)
        expect(response.json().data.downloadUrl).toBe('https://example.com/real-db-fixture.mp4')
        const metrics = await app.inject({ url: '/api/admin/metrics', headers: bearer(admin.token) })
        expect(metrics.json().mostAccessedCourts[0]).toMatchObject({ courtId, accesses: 1 })
    })


    it('exclusão exige motivo e perfil e grava mudança/auditoria atomicamente', async () => {
        // Motivo obrigatório.
        expect((await app.inject({
            method: 'DELETE',
            url: `/api/replays/${availableId}`,
            headers: bearer(manager.token),
            payload: { reason: '' },
        })).statusCode).toBe(400)

        // Motivo com menos de 3 caracteres.
        expect((await app.inject({
            method: 'DELETE',
            url: `/api/replays/${availableId}`,
            headers: bearer(manager.token),
            payload: { reason: 'ab' },
        })).statusCode).toBe(400)

        // Motivo com mais de 500 caracteres.
        expect((await app.inject({
            method: 'DELETE',
            url: `/api/replays/${availableId}`,
            headers: bearer(manager.token),
            payload: { reason: 'a'.repeat(501) },
        })).statusCode).toBe(400)

        // Atleta não pode excluir replay.
        expect((await app.inject({
            method: 'DELETE',
            url: `/api/replays/${availableId}`,
            headers: bearer(user.token),
            payload: { reason: 'Teste sem permissão' },
        })).statusCode).toBe(403)

        // Gestor proprietário pode excluir.
        const response = await app.inject({
            method: 'DELETE',
            url: `/api/replays/${availableId}`,
            headers: bearer(manager.token),
            payload: { reason: 'Solicitação do proprietário' },
        })

        expect(response.statusCode, response.body).toBe(200)

        // Confirma exclusão lógica e remoção da URL pública.
        const persisted = await db.query(
            'SELECT status, arquivo_url FROM replay WHERE id_replay=$1',
            [availableId],
        )

        expect(persisted.rows[0]).toEqual({
            status: 'excluido',
            arquivo_url: null,
        })

        // Confirma o registro de auditoria.
        const audit = await db.query(
            'SELECT id_auth, motivo FROM replay_auditoria WHERE id_replay=$1',
            [availableId],
        )

        expect(audit.rows[0]).toMatchObject({
            id_auth: manager.id,
            motivo: 'Solicitação do proprietário',
        })

        // Replay excluído não pode mais ser baixado.
        expect((await app.inject({
            url: `/api/replays/${availableId}/download`,
            headers: bearer(user.token),
        })).statusCode).toBe(404)

        // Não permite excluir novamente.
        expect((await app.inject({
            method: 'DELETE',
            url: `/api/replays/${availableId}`,
            headers: bearer(manager.token),
            payload: { reason: 'Novamente' },
        })).statusCode).toBe(404)
    })

    it('impede gestor de excluir replay de outra arena', async () => {
        const anotherManager = await account('outrogestor', '85911118888')

        await db.query(
            `INSERT INTO gestor_arena(id_usuario, razao_social, cpf, endereco)
             SELECT id_usuario, 'Outra Arena', '12345678902', 'Rua Teste'
             FROM usuario_auth
             WHERE id_auth=$1`,
            [anotherManager.id],
        )

        const anotherArena = await db.query(
            `INSERT INTO arena(id_gestor, nome, cidade, endereco)
             SELECT id_usuario, 'Outra Arena', 'Fortaleza', 'Rua Teste'
             FROM usuario_auth
             WHERE id_auth=$1
             RETURNING id_arena`,
            [anotherManager.id],
        )

        const anotherCourt = await db.query(
            `INSERT INTO quadra(id_arena, nome)
             VALUES($1, 'Outra Quadra')
             RETURNING id_quadra`,
            [anotherArena.rows[0].id_arena],
        )

        const replay = await db.query(
            `INSERT INTO replay(
                id_quadra,
                arquivo_url,
                data_geracao,
                hora_geracao,
                status,
                criado_em,
                expira_em
            )
            VALUES(
                $1,
                'https://example.com/outro.mp4',
                CURRENT_DATE,
                '15:00',
                'disponivel',
                now(),
                now() + INTERVAL '5 days'
            )
            RETURNING id_replay`,
            [anotherCourt.rows[0].id_quadra],
        )

        const replayId = replay.rows[0].id_replay

        // O gestor original tenta excluir o replay da outra arena.
        const response = await app.inject({
            method: 'DELETE',
            url: `/api/replays/${replayId}`,
            headers: bearer(manager.token),
            payload: { reason: 'Tentativa não autorizada' },
        })

        expect(response.statusCode, response.body).toBe(403)

        // O replay continua intacto.
        const persisted = await db.query(
            'SELECT status, arquivo_url FROM replay WHERE id_replay=$1',
            [replayId],
        )

        expect(persisted.rows[0]).toMatchObject({
            status: 'disponivel',
            arquivo_url: 'https://example.com/outro.mp4',
        })

        // Uma tentativa sem autorização não deve gerar auditoria.
        const audit = await db.query(
            'SELECT id FROM replay_auditoria WHERE id_replay=$1',
            [replayId],
        )

        expect(audit.rowCount).toBe(0)
    })

    it('administrador pode excluir replay e registra auditoria', async () => {
        const response = await app.inject({
            method: 'DELETE',
            url: `/api/replays/${createdId}`,
            headers: bearer(admin.token),
            payload: { reason: 'Moderação administrativa' },
        })

        expect(response.statusCode, response.body).toBe(200)

        // Confirma a exclusão lógica.
        const persisted = await db.query(
            'SELECT status, arquivo_url FROM replay WHERE id_replay=$1',
            [createdId],
        )

        expect(persisted.rows[0]).toEqual({
            status: 'excluido',
            arquivo_url: null,
        })

        // Confirma que a auditoria identifica o administrador.
        const audit = await db.query(
            'SELECT id_auth, motivo FROM replay_auditoria WHERE id_replay=$1',
            [createdId],
        )

        expect(audit.rows[0]).toMatchObject({
            id_auth: admin.id,
            motivo: 'Moderação administrativa',
        })
    })

   it('expira sessão após inatividade e renova por atividade', async () => {
    const expiringUser = await account('sessaoexpira', '85911119991')

    const before = (await db.query(
        'SELECT "expiresAt" FROM "session" WHERE token=$1',
        [expiringUser.token],
    )).rows[0].expiresAt

    await db.query(
        `UPDATE "session"
         SET "expiresAt"=now()+INTERVAL '2 minutes',
             "updatedAt"=now()-INTERVAL '28 minutes'
         WHERE token=$1`,
        [expiringUser.token],
    )

    expect((await app.inject({
        url: '/api/replays',
        headers: bearer(expiringUser.token),
    })).statusCode).toBe(200)

    const after = (await db.query(
        'SELECT "expiresAt" FROM "session" WHERE token=$1',
        [expiringUser.token],
    )).rows[0].expiresAt

    expect(after.getTime()).toBeGreaterThanOrEqual(before.getTime())

    await db.query(
        `UPDATE "session"
         SET "expiresAt"=now()-INTERVAL '1 second'
         WHERE token=$1`,
        [expiringUser.token],
    )

    expect((await app.inject({
        url: '/api/replays',
        headers: bearer(expiringUser.token),
    })).statusCode).toBe(401)
})
    it('rejeita inatividade acima de 30 minutos mesmo com expiração absoluta no futuro', async () => {
        const idle = await account('inativo', '85911117777')
        await db.query(`UPDATE "session" SET "updatedAt"=now()-INTERVAL '31 minutes',"expiresAt"=now()+INTERVAL '1 hour' WHERE token=$1`, [idle.token])
        expect((await app.inject({ url: '/api/replays', headers: bearer(idle.token) })).statusCode).toBe(401)
    })
    it('bloqueia após cinco falhas por e-mail/IP e não aceita senha correta durante bloqueio', async () => {
        await account('bloqueio', '85911115555')
        for (let i = 1; i <= 5; i++) {
            const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'bloqueio@b302.example', password: 'Incorreta1!' } })
            expect(response.statusCode, response.body).toBe(i === 5 ? 429 : 401)
        }
        expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'bloqueio@b302.example', password } })).statusCode).toBe(429)
        expect((await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '127.0.0.2', payload: { email: 'bloqueio@b302.example', password } })).statusCode).toBe(200)
    })
    it('recuperação responde genericamente e não expõe o código na API', async () => {
        await account('recuperacao', '85911116666')
        const response = await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email: 'recuperacao@b302.example' } })
        expect(response.statusCode, response.body).toBe(200)
        const message = deliveries.at(-1)!
        expect(message.to).toBe('recuperacao@b302.example')
        expect(message.text).toContain('10 minutos')
        expect(message.html).toContain('http://localhost:3000/reset-password?token=')
        const token = message.token!
        expect(token).toMatch(/^[0-9a-f-]{36}\.\d{6}$/)
        expect(response.body).not.toContain(token)
        const sentBefore = deliveries.length
        const unknown = await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email: 'desconhecido@b302.example' } })
        expect(unknown.json()).toEqual(response.json())
        expect(deliveries).toHaveLength(sentBefore)
        const stored = (await db.query('SELECT token_hash FROM password_recovery WHERE id=$1', [token.split('.')[0]])).rows[0]
        expect(stored.token_hash).not.toBe(token)
    })
    it('recuperação rejeita senha anterior e consome o código uma única vez, revogando sessões', async () => {
        const token = deliveries.at(-1)!.token!
        const payload = { token, password, passwordConfirmation: password }
        expect((await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload })).statusCode).toBe(422)
        expect(changedNotices('recuperacao@b302.example')).toBe(0)
        const next = 'NovaSenha@2026Segura'
        const response = await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { ...payload, password: next, passwordConfirmation: next } })
        expect(response.statusCode, response.body).toBe(200)
        // Só o caminho de sucesso avisa a troca de senha, e uma única vez.
        expect(changedNotices('recuperacao@b302.example')).toBe(1)
        expect(deliveries.at(-1)!.text).not.toContain(token)
        expect((await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { ...payload, password: next, passwordConfirmation: next } })).statusCode).toBe(401)
        expect(changedNotices('recuperacao@b302.example')).toBe(1)
        const sessions = await db.query(`SELECT 1 FROM "session" s JOIN "user" u ON u.id=s."userId" WHERE u.email='recuperacao@b302.example'`)
        expect(sessions.rowCount).toBe(0)
        expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'recuperacao@b302.example', password: next } })).statusCode).toBe(200)
    })
    it('código expira em 10 minutos e três códigos incorretos bloqueiam a recuperação', async () => {
        const requestReset = () => app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email: 'recuperacao@b302.example' } })
        expect((await requestReset()).statusCode).toBe(200)
        let token = deliveries.at(-1)!.token!
        await db.query(`UPDATE password_recovery SET expires_at=now()-INTERVAL '1 second' WHERE id=$1`, [token.split('.')[0]])
        const next = 'OutraSenha@2026'
        expect((await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, password: next, passwordConfirmation: next } })).statusCode).toBe(401)
        expect((await requestReset()).statusCode).toBe(200)
        token = deliveries.at(-1)!.token!
        const wrong = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0')
        for (let i = 1; i <= 3; i++) expect((await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token: wrong, password: next, passwordConfirmation: next } })).statusCode).toBe(i === 3 ? 429 : 401)
        expect((await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, password: next, passwordConfirmation: next } })).statusCode).toBe(429)
        expect((await requestReset()).statusCode).toBe(429)
        // Código expirado e tentativas esgotadas não avisam troca de senha (só o aviso do teste anterior).
        expect(changedNotices('recuperacao@b302.example')).toBe(1)
    })
    it('não permite alterar telefone por uma rota nativa sem a política de unicidade', async () => {
        const response = await app.inject({ method: 'POST', url: '/api/auth/update-user', headers: bearer(manager.token), payload: { phone: '(85) 91111-3333' } })
        expect(response.statusCode).toBe(400)
        expect((await db.query('SELECT phone FROM "user" WHERE id=$1', [manager.id])).rows[0].phone).toBe('85911112222')
    })
    it('recuperação nativa não permite contornar os limites da RN-07', async () => {
        expect((await app.inject({ method: 'POST', url: '/api/auth/request-password-reset', payload: { email: 'atleta@b302.example' } })).statusCode).toBe(404)
        // Com o prefixo /api, a rota própria (RN-07) ocupa /api/auth/reset-password e tem precedência sobre o
        // curinga /api/auth/* do Better Auth: o formato nativo (newPassword) cai na validação dela, não na rota nativa.
        const native = await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token: 'invalido', newPassword: 'Senha@2026' } })
        expect(native.statusCode).toBe(400)
        expect(native.json().error.code).toBe('VALIDATION_ERROR')
    })
    it('B6-28 bloqueia exclusao nativa, senha incorreta, gestor com arena e ultimo admin', async () => {
        const owner = await account('encerramentosenha', '85911110008')
        const nativeDelete = await app.inject({
            method: 'POST',
            url: '/api/auth/delete-user',
            headers: bearer(owner.token),
            payload: { password },
        })
        expect(nativeDelete.statusCode).toBe(404)

        const wrongPassword = await app.inject({
            method: 'DELETE',
            url: '/api/me',
            headers: bearer(owner.token),
            payload: { password: 'SenhaErrada1!' },
        })
        expect(wrongPassword.statusCode).toBe(403)

        const intact = await db.query(
            `SELECT u.encerrado_em
             FROM usuario u JOIN usuario_auth ua ON ua.id_usuario=u.id_usuario
             WHERE ua.id_auth=$1`,
            [owner.id],
        )
        expect(intact.rows[0].encerrado_em).toBeNull()

        const managerResponse = await app.inject({
            method: 'DELETE',
            url: '/api/me',
            headers: bearer(manager.token),
            payload: { password },
        })
        expect(managerResponse.statusCode).toBe(409)
        expect(managerResponse.json().error.code).toBe('ACCOUNT_HAS_ARENAS')

        const adminResponse = await (async () => {
            const otherAdmins = await db.query<{ id_usuario: string }>(
                `SELECT id_usuario FROM administrador
                 WHERE id_usuario <> (
                     SELECT id_usuario FROM usuario_auth WHERE id_auth = $1
                 )`,
                [admin.id],
            )

            try {
                await db.query(
                    `DELETE FROM administrador
                     WHERE id_usuario <> (
                         SELECT id_usuario FROM usuario_auth WHERE id_auth = $1
                     )`,
                    [admin.id],
                )

                return await app.inject({
                    method: 'DELETE',
                    url: '/api/me',
                    headers: bearer(admin.token),
                    payload: { password },
                })
            } finally {
                await db.query(
                    `INSERT INTO administrador (id_usuario)
                     SELECT unnest($1::uuid[])
                     ON CONFLICT (id_usuario) DO NOTHING`,
                    [otherAdmins.rows.map((row) => row.id_usuario)],
                )
            }
        })()
        expect(adminResponse.statusCode).toBe(409)
        expect(adminResponse.json().error.code).toBe('LAST_ADMIN')
    })

    it('B6-28 encerra a conta, anonimiza o perfil, revoga a sessao e envia aviso', async () => {
        const owner = await account('encerramento', '85911110009')
        const profileId = (await db.query(
            'SELECT id_usuario FROM usuario_auth WHERE id_auth=$1',
            [owner.id],
        )).rows[0].id_usuario
        const sentBefore = deliveries.length

        const response = await app.inject({
            method: 'DELETE',
            url: '/api/me',
            headers: bearer(owner.token),
            payload: { password },
        })

        expect(response.statusCode, response.body).toBe(200)
        expect(response.json()).toEqual({ message: 'Conta encerrada com sucesso' })
        expect(deliveries).toHaveLength(sentBefore + 1)
        expect(deliveries.at(-1)).toMatchObject({
            to: 'encerramento@b302.example',
            subject: expect.stringContaining('encerrada'),
        })

        const profile = (await db.query(
            `SELECT nome,email,telefone,senha_hash,id_perfil,encerrado_em
             FROM usuario WHERE id_usuario=$1`,
            [profileId],
        )).rows[0]

        expect(profile).toMatchObject({
            nome: 'Conta encerrada',
            email: `encerrada-${profileId}@conta-encerrada.invalid`,
            telefone: null,
            senha_hash: null,
            id_perfil: 3,
        })
        expect(profile.encerrado_em).not.toBeNull()

        // avatares da conta entram na fila de exclusão
        expect((await db.query('SELECT motivo FROM object_deletion_job WHERE chave_objeto=$1', [`images/avatars/${owner.id}/`])).rows).toEqual([{ motivo: 'conta_encerrada' }])

        expect((await db.query('SELECT 1 FROM "user" WHERE id=$1', [owner.id])).rowCount).toBe(0)
        expect((await db.query('SELECT 1 FROM "session" WHERE "userId"=$1', [owner.id])).rowCount).toBe(0)
        expect((await db.query('SELECT 1 FROM usuario_auth WHERE id_auth=$1', [owner.id])).rowCount).toBe(0)

        const afterClosure = await app.inject({
            url: '/api/replays',
            headers: bearer(owner.token),
        })
        expect(afterClosure.statusCode).toBe(401)
    })

    it('B6-28 permite encerrar gestor sem arena e nao desfaz fechamento se o email falhar', async () => {
        const owner = await account('gestorsemarena', '85911110010')
        const profileId = (await db.query(
            'SELECT id_usuario FROM usuario_auth WHERE id_auth=$1',
            [owner.id],
        )).rows[0].id_usuario
        const cpf = randomUUID().replace(/\D/g, '').padEnd(11, '0').slice(0, 11)

        await db.query(
            `INSERT INTO gestor_arena(id_usuario,razao_social,cpf,endereco)
             VALUES ($1,'Gestor sem arena',$2,'Rua Teste')`,
            [profileId, cpf],
        )

        sendEmail.mockRejectedValueOnce(new Error('SMTP indisponivel'))

        const response = await app.inject({
            method: 'DELETE',
            url: '/api/me',
            headers: bearer(owner.token),
            payload: { password },
        })

        expect(response.statusCode, response.body).toBe(200)
        expect((await db.query(
            'SELECT 1 FROM gestor_arena WHERE id_usuario=$1',
            [profileId],
        )).rowCount).toBe(0)

        const profile = (await db.query(
            'SELECT id_perfil,encerrado_em FROM usuario WHERE id_usuario=$1',
            [profileId],
        )).rows[0]
        expect(profile.id_perfil).toBe(3)
        expect(profile.encerrado_em).not.toBeNull()
    })
    it('sem serviço de e-mail configurado retorna 503 sem prometer entrega', async () => {
        const sentBefore = deliveries.length
        delete process.env.SMTP_HOST
        try {
            expect((await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email: 'recuperacao@b302.example' } })).statusCode).toBe(503)
        } finally { process.env.SMTP_HOST = smtpEnv.SMTP_HOST }
        expect(deliveries).toHaveLength(sentBefore)
    })
    it('falha no envio da recuperação retorna 503 e descarta o código gerado', async () => {
        await account('falhaenvio', '85911110003')
        sendEmail.mockRejectedValueOnce(new Error('SMTP indisponível'))
        const response = await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email: 'falhaenvio@b302.example' } })
        expect(response.statusCode, response.body).toBe(503)
        const codes = await db.query(`SELECT 1 FROM password_recovery pr JOIN "user" u ON u.id = pr.id_auth WHERE u.email = 'falhaenvio@b302.example'`)
        expect(codes.rowCount).toBe(0)
        const requests = await db.query(`SELECT 1 FROM password_recovery_request WHERE email = 'falhaenvio@b302.example'`)
        expect(requests.rowCount).toBe(0)
    })
    it('falha no aviso de senha alterada não desfaz a redefinição', async () => {
        await account('avisofalha', '85911110006')
        expect((await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { email: 'avisofalha@b302.example' } })).statusCode).toBe(200)
        const token = deliveries.at(-1)!.token!
        const next = 'Redefinida@2026Ok'
        sendEmail.mockRejectedValueOnce(new Error('SMTP indisponível'))
        const response = await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, password: next, passwordConfirmation: next } })
        expect(response.statusCode, response.body).toBe(200)
        expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'avisofalha@b302.example', password: next } })).statusCode).toBe(200)
    })
    it('troca de senha pelo Better Auth (/change-password) avisa o titular', async () => {
        const owner = await account('trocasenha', '85911110007')
        const response = await app.inject({
            method: 'POST', url: '/api/auth/change-password', headers: bearer(owner.token),
            payload: { currentPassword: password, newPassword: 'Trocada@2026Segura' },
        })
        expect(response.statusCode, response.body).toBe(200)
        expect(changedNotices('trocasenha@b302.example')).toBe(1)

        const wrong = await app.inject({
            method: 'POST', url: '/api/auth/change-password', headers: bearer(owner.token),
            payload: { currentPassword: 'SenhaErrada@2026', newPassword: 'Outra@2026Segura' },
        })
        expect(wrong.statusCode).not.toBe(200)
        expect(changedNotices('trocasenha@b302.example')).toBe(1)
    })

    it('retenção apaga vídeo e miniatura no storage, preserva a fila e repete após falha', async () => {
        const { expireReplays, deleteStoredMedia } = await import('../services/replay-retention.js')
        const { storage } = await import('../services/storage.js')
        const deleted = (await db.query('SELECT arquivo_url FROM media_deletion_job WHERE id_replay=$1', [availableId])).rows[0]
        expect(deleted.arquivo_url).toBe('https://example.com/real-db-fixture.mp4')
        await expireReplays(db)
        expect((await db.query('SELECT status,arquivo_url FROM replay WHERE id_replay=$1', [expiredId])).rows[0]).toEqual({ status: 'excluido', arquivo_url: null })
        expect((await deleteStoredMedia(db)).configured).toBe(false)
        // O replay expirado passa a apontar para uma chave do bucket; o disponível segue como URL externa (legado).
        const key = `replays/${arenaId}/${courtId}/2026/01/01/${expiredId}.mp4`
        await db.query('UPDATE media_deletion_job SET arquivo_url=$2 WHERE id_replay=$1', [expiredId, key])
        Object.assign(process.env, s3Env)
        const remove = vi.spyOn(storage, 'remove').mockRejectedValue(new Error('R2 indisponível'))
        try {
            await expect(deleteStoredMedia(db)).rejects.toThrow('storage')
            expect((await db.query('SELECT 1 FROM media_deletion_job WHERE id_replay=$1 AND concluido_em IS NULL', [expiredId])).rowCount).toBe(1)
            remove.mockResolvedValue(undefined)
            await db.query('UPDATE media_deletion_job SET proxima_tentativa_em=NULL')
            const result = await deleteStoredMedia(db)
            expect(result.completed).toBeGreaterThan(0)
            expect(remove).toHaveBeenCalledWith(key)
            expect(remove).toHaveBeenCalledWith(key.replace(/\.mp4$/, '.jpg'))
            expect(remove).not.toHaveBeenCalledWith('https://example.com/real-db-fixture.mp4')
            expect((await db.query('SELECT 1 FROM media_deletion_job WHERE concluido_em IS NULL')).rowCount).toBe(0)
            expect((await deleteStoredMedia(db)).completed).toBe(0)
        } finally {
            remove.mockRestore()
            clearS3Env()
        }
    })

    it('fila de objetos registra a falha com tentativa agendada e conclui na repetição', async () => {
        const { deleteQueuedObjects } = await import('../services/object-deletion.js')
        const { storage } = await import('../services/storage.js')
        const key = 'images/frames/b302-falha.webp'
        await db.query(`INSERT INTO object_deletion_job(chave_objeto,motivo) VALUES($1,'camera_excluida')
            ON CONFLICT (chave_objeto) DO UPDATE SET concluido_em=NULL, tentativas=0, proxima_tentativa_em=NULL`, [key])
        Object.assign(process.env, s3Env)
        const remove = vi.spyOn(storage, 'remove').mockRejectedValue(new Error('R2 indisponível'))
        try {
            await expect(deleteQueuedObjects(db)).rejects.toThrow('exclusões no storage falharam')
            expect((await db.query(`SELECT tentativas::int AS tentativas, ultimo_erro, concluido_em,
                proxima_tentativa_em IS NOT NULL AS agendada FROM object_deletion_job WHERE chave_objeto=$1`, [key])).rows[0])
                .toEqual({ tentativas: 1, ultimo_erro: 'R2 indisponível', concluido_em: null, agendada: true })
            remove.mockResolvedValue(undefined)
            await db.query('UPDATE object_deletion_job SET proxima_tentativa_em=NULL WHERE chave_objeto=$1', [key])
            expect(await deleteQueuedObjects(db)).toMatchObject({ completed: 1, configured: true })
            expect(remove).toHaveBeenCalledWith(key)
            expect((await db.query('SELECT 1 FROM object_deletion_job WHERE chave_objeto=$1 AND concluido_em IS NOT NULL', [key])).rowCount).toBe(1)
        } finally {
            remove.mockRestore()
            clearS3Env()
            await db.query('DELETE FROM object_deletion_job WHERE chave_objeto=$1', [key])
        }
    })

        ; (process.env.POSTMAN_RUNNER ? it : it.skip)('executa a coleção Postman por HTTP real e grava relatório sem credenciais', async () => {
            const court = (await db.query(`INSERT INTO quadra(id_arena,nome) VALUES($1,'Quadra Postman') RETURNING id_quadra`, [arenaId])).rows[0].id_quadra
            const replay = (await db.query(`INSERT INTO replay(id_quadra,arquivo_url,data_geracao,hora_geracao,status,criado_em) VALUES($1,'https://example.com/postman-fixture.mp4',CURRENT_DATE,'14:00','disponivel',now()-INTERVAL '1 day') RETURNING id_replay`, [court])).rows[0].id_replay
            const address = await app.listen({ host: '127.0.0.1', port: 0 })
            const reportDir = await mkdtemp(join(tmpdir(), 'b302-newman-'))
            const report = join(reportDir, 'private.json')
            const args = ['run', 'docs/postman/b302.postman_collection.json', '--reporters', 'cli,json', '--reporter-json-export', report]
            for (const [key, value] of Object.entries({ baseUrl: address, managerEmail: 'gestor@b302.example', managerPassword: password, adminEmail: 'administrador@b302.example', adminPassword: password, courtId: court, availableReplayId: replay })) {
                args.push('--env-var', key + '=' + value)
            }
            let result
            try {
                await promisify(execFile)(process.env.POSTMAN_RUNNER!, args, { maxBuffer: 2 * 1024 * 1024 })
                result = JSON.parse(await readFile(report, 'utf8'))
            } finally { await rm(reportDir, { recursive: true, force: true }) }
            expect(result.run.failures).toHaveLength(0)
            expect(result.run.stats.requests.total).toBe(10)
            const sanitized = {
                executedAt: new Date().toISOString(), runner: 'Newman 6 / coleção Postman v2.1', database: 'PostgreSQL real em banco descartável', requests: result.run.stats.requests.total, assertions: result.run.stats.assertions.total, failures: result.run.failures.length,
                executions: result.run.executions.map((execution: { item: { name: string }; request: { method: string }; response: { code: number }; assertions: Array<{ assertion: string; error?: unknown }> }) => ({ name: execution.item.name, method: execution.request.method, status: execution.response.code, assertions: execution.assertions.map(item => ({ name: item.assertion, passed: !item.error })) }))
            }
            await writeFile('docs/evidencias/b302-postman-resultados.json', JSON.stringify(sanitized, null, 2) + '\n')
        }, 30000)

    describe('B6-19 — CRUD e gestão de quadras e câmeras', () => {
        let foreignArenaId: string
        let foreignCourtId: string
        let foreignCameraId: string
        let createdCourtId: string

        beforeAll(async () => {
            const suffix = Date.now().toString().slice(-8)
            const otherManager = await account(
                `outrogestor-${suffix}`,
                `859${suffix}`
            )

            await db.query(
                `INSERT INTO gestor_arena(id_usuario, razao_social, cpf, endereco)
                 SELECT id_usuario, 'Outra Arena', $2, 'Rua Teste'
                 FROM usuario_auth WHERE id_auth = $1`,
                [otherManager.id, `000${suffix}`]
            )

            const arena = await db.query(
                `INSERT INTO arena(id_gestor, nome, cidade, endereco)
                 SELECT id_usuario, 'Arena de Outro Gestor', 'Fortaleza', 'Rua Teste'
                 FROM usuario_auth WHERE id_auth = $1
                 RETURNING id_arena`,
                [otherManager.id]
            )
            foreignArenaId = arena.rows[0].id_arena

            const court = await db.query(
                `INSERT INTO quadra(id_arena, nome)
                 VALUES ($1, 'Quadra de Outro Gestor')
                 RETURNING id_quadra`,
                [foreignArenaId]
            )
            foreignCourtId = court.rows[0].id_quadra

            const camera = await db.query(
                `INSERT INTO camera(id_quadra, identificador)
                 VALUES ($1, 'Camera de Outro Gestor')
                 RETURNING id_camera`,
                [foreignCourtId]
            )
            foreignCameraId = camera.rows[0].id_camera
        })

        it('exige autenticação para cadastrar e excluir quadras e câmeras', async () => {
            const requests = [
                { method: 'POST', url: '/api/courts', payload: { arenaId, nome: 'Quadra sem autenticação' } },
                { method: 'DELETE', url: `/api/courts/${courtId}` },
                { method: 'POST', url: '/api/cameras', payload: { quadraId: courtId, identificador: 'Camera sem autenticação' } },
                { method: 'DELETE', url: `/api/cameras/${foreignCameraId}` },
            ] as const

            for (const request of requests) {
                expect(
                    (await app.inject(request)).statusCode,
                    `${request.method} ${request.url}`
                ).toBe(401)
            }
        })

        it('permite ao gestor cadastrar quadra na própria arena', async () => {
            const response = await app.inject({
                method: 'POST',
                url: '/api/courts',
                headers: bearer(manager.token),
                payload: { arenaId, nome: 'Quadra B6-19' },
            })

            expect(response.statusCode, response.body).toBe(201)
            expect(response.json().data).toMatchObject({
                arenaId,
                nome: 'Quadra B6-19',
                disponivel: true,
            })

            createdCourtId = response.json().data.id
        })

        it('impede o gestor de cadastrar quadra em arena de terceiros', async () => {
            const response = await app.inject({
                method: 'POST',
                url: '/api/courts',
                headers: bearer(manager.token),
                payload: { arenaId: foreignArenaId, nome: 'Quadra não autorizada' },
            })

            expect(response.statusCode).toBe(403)
        })

        it('impede atleta de cadastrar quadra ou câmera', async () => {
            const courtResponse = await app.inject({
                method: 'POST',
                url: '/api/courts',
                headers: bearer(user.token),
                payload: { arenaId, nome: 'Quadra de atleta' },
            })

            const cameraResponse = await app.inject({
                method: 'POST',
                url: '/api/cameras',
                headers: bearer(user.token),
                payload: { quadraId: courtId, identificador: 'Camera de atleta' },
            })

            expect(courtResponse.statusCode, courtResponse.body).toBe(403)
            expect(cameraResponse.statusCode, cameraResponse.body).toBe(403)
        })

        it('permite cadastrar e excluir câmera da própria arena', async () => {
            const created = await app.inject({
                method: 'POST',
                url: '/api/cameras',
                headers: bearer(manager.token),
                payload: {
                    quadraId: createdCourtId,
                    identificador: 'Camera B6-19',
                },
            })

            expect(created.statusCode, created.body).toBe(201)
            expect(created.json().data).toMatchObject({
                quadraId: createdCourtId,
                identificador: 'Camera B6-19',
                status: 'ativa',
            })

            const cameraId = created.json().data.id

            const deleted = await app.inject({
                method: 'DELETE',
                url: `/api/cameras/${cameraId}`,
                headers: bearer(manager.token),
            })

            expect(deleted.statusCode, deleted.body).toBe(200)
            expect(deleted.json().message).toBe('Câmera excluída com sucesso')

            const persisted = await db.query(
                'SELECT 1 FROM camera WHERE id_camera = $1',
                [cameraId]
            )
            expect(persisted.rowCount).toBe(0)
        })

        it('impede cadastrar câmera em quadra de outra arena', async () => {
            const response = await app.inject({
                method: 'POST',
                url: '/api/cameras',
                headers: bearer(manager.token),
                payload: {
                    quadraId: foreignCourtId,
                    identificador: 'Camera não autorizada',
                },
            })

            expect(response.statusCode).toBe(403)
        })

        it('impede excluir câmera e quadra de outra arena', async () => {
            const cameraResponse = await app.inject({
                method: 'DELETE',
                url: `/api/cameras/${foreignCameraId}`,
                headers: bearer(manager.token),
            })

            const courtResponse = await app.inject({
                method: 'DELETE',
                url: `/api/courts/${foreignCourtId}`,
                headers: bearer(manager.token),
            })

            expect(cameraResponse.statusCode).toBe(403)
            expect(courtResponse.statusCode).toBe(403)

            expect((await db.query(
                'SELECT 1 FROM camera WHERE id_camera = $1',
                [foreignCameraId]
            )).rowCount).toBe(1)

            expect((await db.query(
                'SELECT 1 FROM quadra WHERE id_quadra = $1',
                [foreignCourtId]
            )).rowCount).toBe(1)
        })

        it('impede excluir quadra que possui replays', async () => {
            const response = await app.inject({
                method: 'DELETE',
                url: `/api/courts/${courtId}`,
                headers: bearer(manager.token),
            })

            expect(response.statusCode).toBe(409)
            expect(response.json().error.message).toContain('possui replays')
        })

        it('permite excluir quadra própria sem replays', async () => {
            const response = await app.inject({
                method: 'DELETE',
                url: `/api/courts/${createdCourtId}`,
                headers: bearer(manager.token),
            })

            expect(response.statusCode, response.body).toBe(200)
            expect(response.json().message).toBe('Quadra excluída com sucesso')

            const persisted = await db.query(
                'SELECT 1 FROM quadra WHERE id_quadra = $1',
                [createdCourtId]
            )
            expect(persisted.rowCount).toBe(0)
        })

        it('excluir câmera enfileira o frame do agente e o manual, não a URL externa não migrada', async () => {
            const quadraId = (await db.query(`INSERT INTO quadra(id_arena,nome) VALUES($1,'Quadra B7-03 Câmera') RETURNING id_quadra`, [arenaId])).rows[0].id_quadra
            const cameras = (await db.query(`INSERT INTO camera(id_quadra,identificador) VALUES($1,'B7-A'),($1,'B7-M'),($1,'B7-E') RETURNING id_camera`, [quadraId])).rows.map(row => row.id_camera)
            await db.query(`INSERT INTO camera_frame(id_camera,chave_objeto,url_externa,origem,largura,altura,capturado_em) VALUES
                ($1,$2,NULL,'agente',1920,1080,now()),
                ($3,$4,NULL,'manual',640,360,now()),
                ($5,NULL,'https://outro.exemplo/f.jpg','manual',640,360,now())`,
                [cameras[0], `frames/${arenaId}/${cameras[0]}.jpg`, cameras[1], 'images/frames/manual-b703.webp', cameras[2]])
            const keys = [`frames/${arenaId}/${cameras[0]}.jpg`, 'images/frames/manual-b703.webp', `frames/${arenaId}/${cameras[2]}.jpg`]
            try {
                for (const id of cameras) {
                    expect((await app.inject({ method: 'DELETE', url: `/api/cameras/${id}`, headers: bearer(manager.token) })).statusCode).toBe(200)
                }
                expect((await db.query('SELECT chave_objeto, motivo FROM object_deletion_job WHERE chave_objeto = ANY($1) ORDER BY chave_objeto', [keys])).rows).toEqual([
                    { chave_objeto: `frames/${arenaId}/${cameras[0]}.jpg`, motivo: 'camera_excluida' },
                    { chave_objeto: 'images/frames/manual-b703.webp', motivo: 'camera_excluida' },
                ])
            } finally {
                await db.query('DELETE FROM object_deletion_job WHERE chave_objeto = ANY($1)', [keys])
                await db.query('DELETE FROM quadra WHERE id_quadra = $1', [quadraId])
            }
        })

        it('excluir quadra enfileira os frames de todas as suas câmeras', async () => {
            const quadraId = (await db.query(`INSERT INTO quadra(id_arena,nome) VALUES($1,'Quadra B7-03 Quadra') RETURNING id_quadra`, [arenaId])).rows[0].id_quadra
            const cameras = (await db.query(`INSERT INTO camera(id_quadra,identificador) VALUES($1,'Q-A'),($1,'Q-B') RETURNING id_camera`, [quadraId])).rows.map(row => row.id_camera)
            await db.query(`INSERT INTO camera_frame(id_camera,chave_objeto,url_externa,origem,largura,altura,capturado_em) VALUES
                ($1,$2,NULL,'agente',1920,1080,now()),($3,$4,NULL,'manual',640,360,now())`,
                [cameras[0], `frames/${arenaId}/${cameras[0]}.jpg`, cameras[1], 'images/frames/manual-quadra.webp'])
            const keys = [`frames/${arenaId}/${cameras[0]}.jpg`, 'images/frames/manual-quadra.webp']
            try {
                expect((await app.inject({ method: 'DELETE', url: `/api/courts/${quadraId}`, headers: bearer(manager.token) })).statusCode).toBe(200)
                expect((await db.query('SELECT chave_objeto, motivo FROM object_deletion_job WHERE chave_objeto = ANY($1) ORDER BY chave_objeto', [keys])).rows).toEqual([
                    { chave_objeto: `frames/${arenaId}/${cameras[0]}.jpg`, motivo: 'camera_excluida' },
                    { chave_objeto: 'images/frames/manual-quadra.webp', motivo: 'camera_excluida' },
                ])
                expect((await db.query('SELECT 1 FROM quadra WHERE id_quadra=$1', [quadraId])).rowCount).toBe(0)
            } finally {
                await db.query('DELETE FROM object_deletion_job WHERE chave_objeto = ANY($1)', [keys])
            }
        })
    })
})

describe('Agente da arena — rotas /api/agent com storage simulado', () => {
    let token: string
    let otherToken: string
    let inactiveToken: string
    let agentCourtId: string
    let cameraId: string
    let config: string
    let otherConfig: string
    const agent = (value = token) => ({ authorization: `Bearer ${value}` })
    const configUrl = async (id: string) =>
        `/api/agent/arenas/${(await db.query('SELECT codigo_arena FROM arena WHERE id_arena=$1', [id])).rows[0].codigo_arena}/config`

    beforeAll(async () => {
        Object.assign(process.env, s3Env)
        const { generateAgentToken, hashAgentToken } = await import('../lib/agent-token.js')
        ;[token, otherToken, inactiveToken] = [generateAgentToken(), generateAgentToken(), generateAgentToken()]
        const otherArenaId = (await db.query(`INSERT INTO arena(id_gestor,nome,cidade,endereco)
      SELECT id_gestor,'Arena Vizinha','Fortaleza','Rua 2' FROM arena WHERE id_arena=$1 RETURNING id_arena`, [arenaId])).rows[0].id_arena
        await db.query(`INSERT INTO agente(id_arena,token_hash,ativo) VALUES ($1,$2,true),($3,$4,true),($1,$5,false)`,
            [arenaId, hashAgentToken(token), otherArenaId, hashAgentToken(otherToken), hashAgentToken(inactiveToken)])
        agentCourtId = (await db.query(`INSERT INTO quadra(id_arena,nome) VALUES($1,'Quadra Agente') RETURNING id_quadra`, [arenaId])).rows[0].id_quadra
        cameraId = (await db.query(`INSERT INTO camera(id_quadra,identificador) VALUES($1,'1') RETURNING id_camera`, [agentCourtId])).rows[0].id_camera
        ;[config, otherConfig] = [await configUrl(arenaId), await configUrl(otherArenaId)]
    })

    afterAll(() => {
        vi.restoreAllMocks()
        clearS3Env()
    })

    it('rejeita token ausente, inválido ou inativo com 401 no formato de erro padrão', async () => {
        for (const headers of [{}, agent('token-invalido'), agent(inactiveToken)]) {
            const response = await app.inject({ url: config, headers })
            expect(response.statusCode).toBe(401)
            expect(response.json().error.code).toBe('UNAUTHENTICATED')
        }
    })

    it('config lista quadras disponíveis com a câmera ativa e bloqueia outra arena', async () => {
        const response = await app.inject({ url: config, headers: agent() })
        expect(response.statusCode, response.body).toBe(200)
        const body = response.json()
        expect(body.arena).toEqual({ id_arena: arenaId, codigo_arena: expect.stringMatching(/^ARENA-[2-9A-HJ-NP-Z]{4}$/), nome: 'Arena B302', foto_url: null })
        expect(body.quadras.find((q: { id_quadra: string }) => q.id_quadra === agentCourtId).camera).toEqual({ id_camera: cameraId, identificador: '1', composicao: null })
        expect((await db.query('SELECT ultimo_contato_em FROM agente WHERE id_arena=$1 AND ativo', [arenaId])).rows[0].ultimo_contato_em).not.toBeNull()
        expect((await app.inject({ url: config, headers: agent(otherToken) })).statusCode).toBe(403)
    })

    it('config devolve a composição da câmera ativa (e só dela), com números e nomes em português', async () => {
        const inactiveId = (await db.query(`INSERT INTO camera(id_quadra,identificador,status) VALUES($1,'0','inativa') RETURNING id_camera`, [agentCourtId])).rows[0].id_camera
        const secondId = (await db.query(`INSERT INTO camera(id_quadra,identificador) VALUES($1,'2') RETURNING id_camera`, [agentCourtId])).rows[0].id_camera
        // Só a câmera inativa e a segunda (não ativa na ordem) têm composição: a ativa herda.
        await db.query(`INSERT INTO camera_composicao(id_camera,proporcao,posicao_video) VALUES($1,'1:1','alto'),($2,'16:9','alto')`, [inactiveId, secondId])
        const courtOf = async () => ((await app.inject({ url: config, headers: agent() })).json().quadras as { id_quadra: string; camera: { composicao: unknown } }[])
            .find(q => q.id_quadra === agentCourtId)!.camera
        expect((await courtOf()).composicao).toBeNull()

        await db.query(`INSERT INTO camera_composicao(id_camera,proporcao,recorte_x,recorte_y,recorte_zoom,posicao_video,arte_fundo,versao)
            VALUES($1,'4:5',0.42,0.55,1.25,'alto','quadra',3)`, [cameraId])
        const camera = await courtOf()
        expect(camera).toEqual({
            id_camera: cameraId, identificador: '1',
            composicao: { versao: 3, proporcao: '4:5', recorte: { x: 0.42, y: 0.55, zoom: 1.25 }, posicao_video: 'alto', arte_fundo: 'quadra' },
        })
        await db.query('DELETE FROM camera WHERE id_camera = ANY($1::uuid[])', [[inactiveId, secondId]])
        await db.query('DELETE FROM camera_composicao WHERE id_camera = $1', [cameraId])
    })

    it('config devolve os patrocinadores de cada quadra para a marca d\'água', async () => {
        const plainCourtId = (await db.query(`INSERT INTO quadra(id_arena,nome) VALUES($1,'Quadra Sem Patrocinio') RETURNING id_quadra`, [arenaId])).rows[0].id_quadra
        const sponsors = (await db.query(`INSERT INTO patrocinador(id_gestor,nome,foto_url,duracao,escala,valor)
      SELECT id_gestor, v.nome, v.foto_url, v.duracao, v.escala, 100 FROM arena,
             (VALUES ('Zeta Agente','https://cdn.exemplo/zeta.png',10,0.75),('Alfa Agente',NULL,30,1.00)) v(nome,foto_url,duracao,escala)
       WHERE id_arena=$1 RETURNING id_patrocinador, nome`, [arenaId])).rows
        await db.query(`INSERT INTO quadra_patrocinador(id_quadra,id_patrocinador) SELECT $1, unnest($2::uuid[])`,
            [agentCourtId, sponsors.map(s => s.id_patrocinador)])
        const idOf = (nome: string) => sponsors.find(s => s.nome === nome).id_patrocinador

        const response = await app.inject({ url: config, headers: agent() })
        expect(response.statusCode, response.body).toBe(200)
        const courts = response.json().quadras as { id_quadra: string; patrocinadores: unknown[] }[]
        // Ordem estável por nome; patrocinador sem logo vem com foto_url null; escala como número.
        expect(courts.find(q => q.id_quadra === agentCourtId)!.patrocinadores).toEqual([
            { id_patrocinador: idOf('Alfa Agente'), nome: 'Alfa Agente', foto_url: null, duracao: 30, escala: 1 },
            { id_patrocinador: idOf('Zeta Agente'), nome: 'Zeta Agente', foto_url: 'https://cdn.exemplo/zeta.png', duracao: 10, escala: 0.75 },
        ])
        expect(courts.find(q => q.id_quadra === plainCourtId)!.patrocinadores).toEqual([])

        await db.query('DELETE FROM patrocinador WHERE id_patrocinador = ANY($1::uuid[])', [sponsors.map(s => s.id_patrocinador)])
        await db.query('DELETE FROM quadra WHERE id_quadra = $1', [plainCourtId])
    })

    it('config devolve a logo da arena e reflete a troca e a remoção feitas pelo PATCH', async () => {
        const arenaOf = async () => (await app.inject({ url: config, headers: agent() })).json().arena
        const withoutImage = await arenaOf()
        expect(withoutImage.foto_url).toBeNull()

        // Cadastro, troca e remoção: a leitura seguinte já traz o valor novo, sem alterar os demais campos.
        for (const fotoUrl of ['https://cdn.exemplo/arena.webp', 'https://cdn.exemplo/arena-nova.webp', null]) {
            const patch = await app.inject({ method: 'PATCH', url: `/api/arenas/${arenaId}`, headers: bearer(manager.token), payload: { fotoUrl } })
            expect(patch.statusCode, patch.body).toBe(200)
            expect(await arenaOf()).toEqual({ ...withoutImage, foto_url: fotoUrl })
        }
    })

    it('config identifica a arena só pelo código e não revela códigos de outras arenas', async () => {
        // Código de outra arena ou inexistente: 403, sem revelar se o código existe.
        expect((await app.inject({ url: otherConfig, headers: agent() })).statusCode).toBe(403)
        expect((await app.inject({ url: '/api/agent/arenas/ARENA-ZZZZ/config', headers: agent() })).statusCode).toBe(403)
        // O UUID deixa de identificar a arena; minúsculas e caracteres ambíguos (0, O, 1, I) não fazem parte do formato.
        for (const invalid of [arenaId, 'arena-7k3p', 'ARENA-0O1I', 'ARENA-7K3']) {
            const response = await app.inject({ url: `/api/agent/arenas/${invalid}/config`, headers: agent() })
            expect(response.statusCode, invalid).toBe(400)
            expect(response.json().error.code).toBe('VALIDATION_ERROR')
        }
    })

    it('fluxo criar → upload-urls → complete publica o replay e isola outras arenas', async () => {
        const { storage } = await import('../services/storage.js')
        vi.spyOn(storage, 'presignPut').mockImplementation(async (key: string, contentType: string) =>
            ({ url: `https://r2.test.invalid/${key}?assinatura`, method: 'PUT' as const, headers: { 'Content-Type': contentType } }))
        const exists = vi.spyOn(storage, 'exists').mockResolvedValue({ ok: false })
        // A URL assinada carrega a chave, para diferenciar vídeo e miniatura.
        vi.spyOn(storage, 'presignGet').mockImplementation(async (key: string) => `https://r2.test.invalid/${key}?assinatura`)

        const pressedAt = new Date(Date.now() - 5_000).toISOString()
        const created = await app.inject({ method: 'POST', url: '/api/agent/replays', headers: agent(), payload: { id_quadra: agentCourtId, pressed_at: pressedAt } })
        expect(created.statusCode, created.body).toBe(201)
        const replay = created.json()
        expect(replay.status).toBe('pendente')
        expect(new Date(replay.criado_em).toISOString()).toBe(pressedAt)

        // Reenvio do mesmo clique devolve o mesmo replay; outro clique dentro do intervalo mínimo (10 s) é recusado com 422.
        const retry = await app.inject({ method: 'POST', url: '/api/agent/replays', headers: agent(), payload: { id_quadra: agentCourtId, pressed_at: pressedAt } })
        expect([retry.statusCode, retry.json().id_replay]).toEqual([200, replay.id_replay])
        const tooSoon = await app.inject({ method: 'POST', url: '/api/agent/replays', headers: agent(), payload: { id_quadra: agentCourtId, pressed_at: new Date(Date.parse(pressedAt) + 5_000).toISOString() } })
        expect(tooSoon.statusCode).toBe(422)
        expect(tooSoon.json().error).toEqual({ code: 'MIN_INTERVAL', message: expect.any(String) })
        expect((await app.inject({ method: 'POST', url: '/api/agent/replays', headers: agent(otherToken), payload: { id_quadra: agentCourtId, pressed_at: pressedAt } })).statusCode).toBe(403)
        expect((await app.inject({ method: 'POST', url: '/api/agent/replays', headers: agent(), payload: { id_quadra: randomUUID(), pressed_at: pressedAt } })).statusCode).toBe(404)

        const urls = await app.inject({ method: 'POST', url: `/api/agent/replays/${replay.id_replay}/upload-urls`, headers: agent(), payload: {} })
        expect(urls.statusCode, urls.body).toBe(200)
        const { video, thumb, expira_em_segundos } = urls.json()
        expect(expira_em_segundos).toBe(600)
        expect(video.key).toMatch(new RegExp(`^replays/${arenaId}/${agentCourtId}/\\d{4}/\\d{2}/\\d{2}/${replay.id_replay}\\.mp4$`))
        expect(thumb.key).toBe(video.key.replace(/\.mp4$/, '.jpg'))
        expect(video).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'video/mp4' } })
        expect((await app.inject({ method: 'POST', url: `/api/agent/replays/${replay.id_replay}/upload-urls`, headers: agent(otherToken), payload: {} })).statusCode).toBe(403)

        // Vídeo ainda não chegou ao bucket: 409 para o agente tentar de novo.
        expect((await app.inject({ method: 'POST', url: `/api/agent/replays/${replay.id_replay}/complete`, headers: agent(), payload: {} })).statusCode).toBe(409)
        exists.mockResolvedValue({ ok: true, size: 4_000_000 })
        const completed = await app.inject({ method: 'POST', url: `/api/agent/replays/${replay.id_replay}/complete`, headers: agent(), payload: {} })
        expect(completed.statusCode, completed.body).toBe(200)
        expect(completed.json()).toMatchObject({ status: 'disponivel', arquivo_url: video.key })
        expect((await app.inject({ method: 'POST', url: `/api/agent/replays/${replay.id_replay}/complete`, headers: agent(), payload: {} })).statusCode).toBe(200)
        expect((await app.inject({ method: 'POST', url: `/api/agent/replays/${replay.id_replay}/upload-urls`, headers: agent(), payload: {} })).statusCode).toBe(409)

        const metadata = (await db.query('SELECT id_camera, tamanho_bytes::int AS size FROM replay_metadado WHERE id_replay=$1', [replay.id_replay])).rows[0]
        expect(metadata).toEqual({ id_camera: cameraId, size: 4_000_000 })
        const log = (await db.query('SELECT resultado, origem FROM gravacao_log WHERE id_replay=$1', [replay.id_replay])).rows
        expect(log).toEqual([{ resultado: 'sucesso', origem: 'botoeira' }])

        // O app recebe URL temporária em vez da chave do objeto (conta nova: sessões anteriores foram encerradas pela suíte).
        const viewer = await account('espectador', '85977776666')
        const detail = await app.inject({ url: `/api/replays/${replay.id_replay}`, headers: bearer(viewer.token) })
        expect(detail.statusCode, detail.body).toBe(200)
        const videoUrl = `https://r2.test.invalid/${video.key}?assinatura`
        const thumbnailUrl = `https://r2.test.invalid/${thumb.key}?assinatura`
        expect(detail.json().data).toMatchObject({ videoUrl, thumbnailUrl })
        const list = await app.inject({ url: `/api/replays?courtId=${agentCourtId}`, headers: bearer(viewer.token) })
        expect(list.json().data).toEqual([expect.objectContaining({ downloadUrl: videoUrl, thumbnailUrl })])
        const download = await app.inject({ url: `/api/replays/${replay.id_replay}/download`, headers: bearer(viewer.token) })
        expect(download.json().data.downloadUrl).toBe(videoUrl)

        // URL externa (legado) não tem miniatura no bucket.
        await db.query('UPDATE replay SET arquivo_url=$2 WHERE id_replay=$1', [replay.id_replay, 'https://legado.test.invalid/video.mp4'])
        const legacy = await app.inject({ url: `/api/replays/${replay.id_replay}`, headers: bearer(viewer.token) })
        expect(legacy.json().data).toMatchObject({ videoUrl: 'https://legado.test.invalid/video.mp4', thumbnailUrl: null })
    })

    it('quadra indisponível retorna 422 e DELETE descarta o pendente registrando a falha', async () => {
        const pressedAt = new Date(Date.now() - 120_000).toISOString()
        await db.query('UPDATE quadra SET disponivel=false WHERE id_quadra=$1', [agentCourtId])
        expect((await app.inject({ method: 'POST', url: '/api/agent/replays', headers: agent(), payload: { id_quadra: agentCourtId, pressed_at: pressedAt } })).statusCode).toBe(422)
        await db.query('UPDATE quadra SET disponivel=true WHERE id_quadra=$1', [agentCourtId])

        const created = await app.inject({ method: 'POST', url: '/api/agent/replays', headers: agent(), payload: { id_quadra: agentCourtId, pressed_at: pressedAt } })
        expect(created.statusCode, created.body).toBe(201)
        const id = created.json().id_replay
        const discarded = await app.inject({ method: 'DELETE', url: `/api/agent/replays/${id}`, headers: agent(), payload: { reason: 'ffmpeg falhou' } })
        expect(discarded.statusCode, discarded.body).toBe(204)
        expect((await db.query('SELECT status FROM replay WHERE id_replay=$1', [id])).rows[0].status).toBe('excluido')
        expect((await db.query('SELECT resultado, erro_mensagem FROM gravacao_log WHERE id_replay=$1', [id])).rows).toEqual([{ resultado: 'falha', erro_mensagem: 'ffmpeg falhou' }])
        expect((await app.inject({ method: 'DELETE', url: `/api/agent/replays/${id}`, headers: agent() })).statusCode).toBe(404)
    })

    it('frame: frame-upload-url e frame/complete gravam o frame do agente e isolam outras arenas', async () => {
        const { storage } = await import('../services/storage.js')
        vi.spyOn(storage, 'presignPut').mockImplementation(async (key: string, contentType: string) =>
            ({ url: `https://r2.test.invalid/${key}?assinatura`, method: 'PUT' as const, headers: { 'Content-Type': contentType } }))
        const exists = vi.spyOn(storage, 'exists').mockResolvedValue({ ok: false })
        const base = `/api/agent/cameras/${cameraId}`
        const key = `frames/${arenaId}/${cameraId}.jpg`
        const capture = { largura: 1920, altura: 1080, capturado_em: new Date(Date.now() - 1_000).toISOString() }

        const urls = await app.inject({ method: 'POST', url: `${base}/frame-upload-url`, headers: agent(), payload: {} })
        expect(urls.statusCode, urls.body).toBe(200)
        expect(urls.json()).toEqual({ expira_em_segundos: 600, key, url: `https://r2.test.invalid/${key}?assinatura`, method: 'PUT', headers: { 'Content-Type': 'image/jpeg' } })

        // Outra arena: 403; câmera inexistente: 404; sem token: 401.
        for (const path of ['frame-upload-url', 'frame/complete']) {
            expect((await app.inject({ method: 'POST', url: `${base}/${path}`, headers: agent(otherToken), payload: capture })).statusCode, path).toBe(403)
            expect((await app.inject({ method: 'POST', url: `/api/agent/cameras/${randomUUID()}/${path}`, headers: agent(), payload: capture })).statusCode, path).toBe(404)
            expect((await app.inject({ method: 'POST', url: `${base}/${path}`, payload: capture })).statusCode, path).toBe(401)
        }

        // Objeto ainda ausente: 409; capturado_em no futuro: 422; corpo inválido: 400.
        expect((await app.inject({ method: 'POST', url: `${base}/frame/complete`, headers: agent(), payload: capture })).statusCode).toBe(409)
        exists.mockResolvedValue({ ok: true, size: 90_000 })
        const future = await app.inject({ method: 'POST', url: `${base}/frame/complete`, headers: agent(), payload: { ...capture, capturado_em: new Date(Date.now() + 3_600_000).toISOString() } })
        expect(future.statusCode).toBe(422)
        expect((await app.inject({ method: 'POST', url: `${base}/frame/complete`, headers: agent(), payload: { ...capture, largura: 0 } })).statusCode).toBe(400)

        const done = await app.inject({ method: 'POST', url: `${base}/frame/complete`, headers: agent(), payload: capture })
        expect(done.statusCode, done.body).toBe(200)
        expect(done.json()).toEqual({ capturado_em: capture.capturado_em })
        expect(exists).toHaveBeenLastCalledWith(key)
        expect((await db.query('SELECT chave_objeto, url_externa, origem, largura, altura FROM camera_frame WHERE id_camera=$1', [cameraId])).rows)
            .toEqual([{ chave_objeto: key, url_externa: null, origem: 'agente', largura: 1920, altura: 1080 }])

        // Repetir sobrescreve (um frame por câmera); o manual do admin depois substitui o do agente.
        expect((await app.inject({ method: 'POST', url: `${base}/frame/complete`, headers: agent(), payload: { ...capture, largura: 1280, altura: 720 } })).statusCode).toBe(200)
        expect((await db.query('SELECT largura FROM camera_frame WHERE id_camera=$1', [cameraId])).rows).toEqual([{ largura: 1280 }])
        // O manual do admin depois substitui o do agente (antigo: fora da janela de 24 h).
        await db.query(`UPDATE camera_frame SET chave_objeto=NULL, url_externa='https://cdn.exemplo/m.jpg', origem='manual', capturado_em=now()-INTERVAL '25 hours' WHERE id_camera=$1`, [cameraId])
        expect((await app.inject({ method: 'POST', url: `${base}/frame/complete`, headers: agent(), payload: capture })).statusCode).toBe(200)
        expect((await db.query('SELECT chave_objeto, url_externa, origem FROM camera_frame WHERE id_camera=$1', [cameraId])).rows)
            .toEqual([{ chave_objeto: key, url_externa: null, origem: 'agente' }])

        // Sem storage configurado (dev): 503 STORAGE_UNAVAILABLE.
        clearS3Env()
        const unavailable = await app.inject({ method: 'POST', url: `${base}/frame-upload-url`, headers: agent(), payload: {} })
        expect(unavailable.statusCode).toBe(503)
        expect(unavailable.json().error.code).toBe('STORAGE_UNAVAILABLE')
        Object.assign(process.env, s3Env)
    })

    it('frame: agente respeita o manual recente por 24 h e substitui o antigo enfileirando o objeto', async () => {
        const { storage } = await import('../services/storage.js')
        vi.spyOn(storage, 'exists').mockResolvedValue({ ok: true, size: 90_000 })
        const base = `/api/agent/cameras/${cameraId}`
        const key = `frames/${arenaId}/${cameraId}.jpg`
        const capture = { largura: 1920, altura: 1080, capturado_em: new Date(Date.now() - 1_000).toISOString() }
        const frame = async () => (await db.query('SELECT chave_objeto, url_externa, origem FROM camera_frame WHERE id_camera=$1', [cameraId])).rows[0]
        const queueKey = 'images/frames/manual-recente.webp'
        try {
            // Manual recente: o agente não substitui; o objeto gravado por ele fica no bucket (chave fixa, não acumula).
            await db.query(`UPDATE camera_frame SET chave_objeto=$2, url_externa=NULL, origem='manual', capturado_em=now()-INTERVAL '1 hour' WHERE id_camera=$1`,
                [cameraId, queueKey])
            const held = await app.inject({ method: 'POST', url: `${base}/frame/complete`, headers: agent(), payload: capture })
            expect(held.statusCode, held.body).toBe(200)
            expect(held.json()).toEqual({ capturado_em: capture.capturado_em, ignorado: true, motivo: 'frame_manual_recente' })
            expect(await frame()).toEqual({ chave_objeto: queueKey, url_externa: null, origem: 'manual' })

            // Manual antigo (fora da janela de 24 h, forçado via SQL): o agente substitui e enfileira o objeto do manual.
            await db.query(`UPDATE camera_frame SET capturado_em=now()-INTERVAL '25 hours' WHERE id_camera=$1`, [cameraId])
            const done = await app.inject({ method: 'POST', url: `${base}/frame/complete`, headers: agent(), payload: capture })
            expect(done.statusCode, done.body).toBe(200)
            expect(done.json()).toEqual({ capturado_em: capture.capturado_em })
            expect(await frame()).toEqual({ chave_objeto: key, url_externa: null, origem: 'agente' })
            expect((await db.query('SELECT motivo FROM object_deletion_job WHERE chave_objeto=$1', [queueKey])).rows).toEqual([{ motivo: 'frame_manual_substituido' }])
        } finally {
            await db.query('DELETE FROM object_deletion_job WHERE chave_objeto=$1', [queueKey])
        }
    })

    it('composition/applied grava a versão aplicada, aceita antiga e null e recusa versão maior com 422', async () => {
        const url = `/api/agent/cameras/${cameraId}/composition/applied`
        const applied = async () => (await db.query('SELECT versao_aplicada AS v, aplicada_em IS NOT NULL AS has_date FROM camera_composicao WHERE id_camera=$1', [cameraId])).rows[0]
        // Sem composição própria (herda): só null é aceito.
        expect((await app.inject({ method: 'POST', url, headers: agent(), payload: { versao: null } })).statusCode).toBe(200)
        expect((await app.inject({ method: 'POST', url, headers: agent(), payload: { versao: 1 } })).statusCode).toBe(422)

        await db.query(`INSERT INTO camera_composicao(id_camera,proporcao,versao) VALUES($1,'4:5',3)`, [cameraId])
        const ok = await app.inject({ method: 'POST', url, headers: agent(), payload: { versao: 3 } })
        expect(ok.statusCode, ok.body).toBe(200)
        expect(await applied()).toEqual({ v: 3, has_date: true })
        expect((await app.inject({ method: 'POST', url, headers: agent(), payload: { versao: 4 } })).statusCode).toBe(422)
        expect(await applied()).toEqual({ v: 3, has_date: true })
        // Versão antiga é aceita: o front segue mostrando "aguardando".
        expect((await app.inject({ method: 'POST', url, headers: agent(), payload: { versao: 2 } })).statusCode).toBe(200)
        expect((await applied()).v).toBe(2)
        // null limpa a confirmação.
        expect((await app.inject({ method: 'POST', url, headers: agent(), payload: { versao: null } })).statusCode).toBe(200)
        expect(await applied()).toEqual({ v: null, has_date: false })
        for (const payload of [{}, { versao: 0 }, { versao: 1.5 }, { versao: '2' }]) {
            expect((await app.inject({ method: 'POST', url, headers: agent(), payload })).statusCode, JSON.stringify(payload)).toBe(400)
        }
        // Outra arena: 403; inexistente: 404.
        expect((await app.inject({ method: 'POST', url, headers: agent(otherToken), payload: { versao: 1 } })).statusCode).toBe(403)
        expect((await app.inject({ method: 'POST', url: `/api/agent/cameras/${randomUUID()}/composition/applied`, headers: agent(), payload: { versao: 1 } })).statusCode).toBe(404)
        await db.query('DELETE FROM camera_composicao WHERE id_camera=$1', [cameraId])
    })

    it('complete aceita duracao_segundos opcional (arredondada, 1 a 120) e mantém 30 sem o campo', async () => {
        const { storage } = await import('../services/storage.js')
        vi.spyOn(storage, 'exists').mockResolvedValue({ ok: true, size: 1_000_000 })
        vi.spyOn(storage, 'presignGet').mockResolvedValue('https://r2.test.invalid/assinada')
        const durationCourtId = (await db.query(`INSERT INTO quadra(id_arena,nome) VALUES($1,'Quadra Duração') RETURNING id_quadra`, [arenaId])).rows[0].id_quadra
        const viewer = await account('espectador-duracao', '85977773333')
        const publish = async (hoursAgo: number, payload?: unknown) => {
            const created = await app.inject({ method: 'POST', url: '/api/agent/replays', headers: agent(),
                payload: { id_quadra: durationCourtId, pressed_at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() } })
            expect(created.statusCode, created.body).toBe(201)
            const id = created.json().id_replay as string
            return { id, response: await app.inject({ method: 'POST', url: `/api/agent/replays/${id}/complete`, headers: agent(), payload: payload as never }) }
        }
        const durationOf = async (id: string) => (await app.inject({ url: `/api/replays/${id}`, headers: bearer(viewer.token) })).json().data.duration

        const real = await publish(3, { duracao_segundos: 27 })
        expect(real.response.statusCode, real.response.body).toBe(200)
        expect(await durationOf(real.id)).toBe(27)
        const legacy = await publish(2, {})
        expect(legacy.response.statusCode).toBe(200)
        expect(await durationOf(legacy.id)).toBe(30)
        const rounded = await publish(1, { duracao_segundos: 26.6 })
        expect(await durationOf(rounded.id)).toBe(27)

        // Fora de 1 a 120 ou de outro tipo: 400, e o replay continua pendente.
        for (const [index, duracao_segundos] of [0, 121, 0.2, 'x'].entries()) {
            const created = await app.inject({ method: 'POST', url: '/api/agent/replays', headers: agent(),
                payload: { id_quadra: durationCourtId, pressed_at: new Date(Date.now() - (10 + index) * 3_600_000).toISOString() } })
            const bad = await app.inject({ method: 'POST', url: `/api/agent/replays/${created.json().id_replay}/complete`, headers: agent(), payload: { duracao_segundos } })
            expect(bad.statusCode, String(duracao_segundos)).toBe(400)
            expect((await db.query('SELECT status FROM replay WHERE id_replay=$1', [created.json().id_replay])).rows[0].status).toBe('pendente')
        }
    })

    // Por último: a rotação desativa o token usado pelos testes anteriores.
    it('ADM gera o token do agente pela rota e desativa os anteriores da arena', async () => {
        const url = `/api/arenas/${arenaId}/agent-token`
        expect((await app.inject({ method: 'POST', url })).statusCode).toBe(401)
        // Conta nova: sessões anteriores foram encerradas pela suíte.
        const operator = await account('operador', '85977775555')
        expect((await app.inject({ method: 'POST', url, headers: bearer(operator.token) })).statusCode).toBe(403)
        await db.query(`INSERT INTO administrador(id_usuario) SELECT id_usuario FROM usuario_auth WHERE id_auth=$1`, [operator.id])
        expect((await app.inject({ method: 'POST', url: '/api/arenas/nao-e-uuid/agent-token', headers: bearer(operator.token) })).statusCode).toBe(400)
        expect((await app.inject({ method: 'POST', url: `/api/arenas/${randomUUID()}/agent-token`, headers: bearer(operator.token) })).statusCode).toBe(404)

        const issued = await app.inject({ method: 'POST', url, headers: bearer(operator.token) })
        expect(issued.statusCode, issued.body).toBe(201)
        expect(issued.headers['cache-control']).toBe('no-store')
        const body = issued.json()
        const { codigo_arena } = (await db.query('SELECT codigo_arena FROM arena WHERE id_arena=$1', [arenaId])).rows[0]
        expect(body).toEqual({ agentId: expect.any(String), arenaId, arenaCode: codigo_arena, token: expect.any(String), revokedAgents: 1 })
        const { hashAgentToken } = await import('../lib/agent-token.js')
        expect((await db.query('SELECT id_agente, ativo FROM agente WHERE token_hash=$1', [hashAgentToken(body.token)])).rows)
            .toEqual([{ id_agente: body.agentId, ativo: true }])

        // O token anterior deixa de valer, o novo já autentica e o agente da outra arena segue ativo.
        expect((await app.inject({ url: config, headers: agent() })).statusCode).toBe(401)
        expect((await app.inject({ url: config, headers: agent(body.token) })).statusCode).toBe(200)
        expect((await app.inject({ url: config, headers: agent(otherToken) })).statusCode).toBe(403)
    })

    it('B6-32 — ADM lista o status do token por arena e revoga o token sem gerar outro', async () => {
        const url = `/api/arenas/${arenaId}/agent-token`
        const list = '/api/arenas/agent-tokens?limit=100'
        expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(401)
        expect((await app.inject({ url: list })).statusCode).toBe(401)
        const operator = await account('revogador', '85977774444')
        expect((await app.inject({ method: 'DELETE', url, headers: bearer(operator.token) })).statusCode).toBe(403)
        expect((await app.inject({ url: list, headers: bearer(operator.token) })).statusCode).toBe(403)
        await db.query(`INSERT INTO administrador(id_usuario) SELECT id_usuario FROM usuario_auth WHERE id_auth=$1`, [operator.id])
        const headers = bearer(operator.token)
        expect((await app.inject({ method: 'DELETE', url: '/api/arenas/nao-e-uuid/agent-token', headers })).statusCode).toBe(400)
        expect((await app.inject({ method: 'DELETE', url: `/api/arenas/${randomUUID()}/agent-token`, headers })).statusCode).toBe(404)

        const otherArenaId = (await db.query(`SELECT id_arena FROM agente WHERE ativo AND id_arena<>$1`, [arenaId])).rows[0].id_arena
        const statusOf = async (id: string) => {
            const response = await app.inject({ url: list, headers })
            expect(response.statusCode, response.body).toBe(200)
            return response.json().data.find((arena: { id: string }) => arena.id === id)
        }
        // Antes da revogação, as duas arenas têm agente ativo (o da outra arena já fez contato).
        expect((await statusOf(arenaId)).agent).toEqual({ id: expect.any(String), createdAt: expect.any(String), lastContactAt: expect.any(String) })
        expect((await statusOf(otherArenaId)).agent).toEqual({ id: expect.any(String), createdAt: expect.any(String), lastContactAt: expect.any(String) })

        const revoked = await app.inject({ method: 'DELETE', url, headers })
        expect(revoked.statusCode, revoked.body).toBe(200)
        const { codigo_arena } = (await db.query('SELECT codigo_arena FROM arena WHERE id_arena=$1', [arenaId])).rows[0]
        expect(revoked.json()).toEqual({ arenaId, arenaCode: codigo_arena, revokedAgents: 1 })
        // Desativa sem apagar: o histórico do agente continua no banco.
        expect((await db.query('SELECT count(*)::int AS total, count(*) FILTER (WHERE ativo)::int AS ativos FROM agente WHERE id_arena=$1', [arenaId])).rows[0])
            .toEqual({ total: expect.any(Number), ativos: 0 })

        // Idempotente, sem afetar a outra arena.
        expect((await app.inject({ method: 'DELETE', url, headers })).json().revokedAgents).toBe(0)
        expect((await statusOf(arenaId)).agent).toBeNull()
        expect((await statusOf(otherArenaId)).agent).not.toBeNull()
        expect((await app.inject({ url: otherConfig, headers: agent(otherToken) })).statusCode).toBe(200)
    })
})

describe('B7-02 — composição por câmera: migração 019', () => {
    it('semeia uma câmera com composição própria e as demais herdando', async () => {
        const own = await db.query(`SELECT c.identificador, cc.proporcao, cc.recorte_x::float8 AS x, cc.versao, cc.versao_aplicada
            FROM camera_composicao cc JOIN camera c ON c.id_camera = cc.id_camera`)
        expect(own.rows).toEqual([{ identificador: 'CAM-BELEM-01', proporcao: '4:5', x: 0.42, versao: 1, versao_aplicada: null }])
        const inheriting = await db.query(`SELECT count(*)::int AS total FROM camera c
            WHERE NOT EXISTS (SELECT 1 FROM camera_composicao cc WHERE cc.id_camera = c.id_camera)`)
        expect(inheriting.rows[0].total).toBeGreaterThan(0)
    })

    it('arte_fundo omitida recebe o default padrao (migração 021)', async () => {
        const cameraId = (await db.query(`INSERT INTO camera(id_quadra,identificador) VALUES($1,'MIG-DEFAULT') RETURNING id_camera`, [courtId])).rows[0].id_camera
        const inserted = await db.query(`INSERT INTO camera_composicao(id_camera,proporcao) VALUES($1,'16:9') RETURNING arte_fundo`, [cameraId])
        expect(inserted.rows[0].arte_fundo).toBe('padrao')
        await db.query('DELETE FROM camera WHERE id_camera=$1', [cameraId])
    })

    it('aceita duração de replay entre 1 e 120 s e recusa fora disso', async () => {
        const insert = (seconds: number) => db.query(
            `INSERT INTO replay(id_quadra,data_geracao,hora_geracao,duracao_segundos) VALUES($1,CURRENT_DATE,'09:00',$2) RETURNING duracao_segundos`,
            [courtId, seconds])
        expect((await insert(27)).rows[0].duracao_segundos).toBe(27)
        expect((await insert(120)).rows[0].duracao_segundos).toBe(120)
        for (const seconds of [0, 121]) await expect(insert(seconds)).rejects.toMatchObject({ code: '23514' })
    })

    it('recusa valores fora da lista fechada e frame sem origem de arquivo', async () => {
        const cameraId = (await db.query(`INSERT INTO camera(id_quadra,identificador) VALUES($1,'MIG-1') RETURNING id_camera`, [courtId])).rows[0].id_camera
        const compose = (proporcao: string, zoom = 1) => db.query(
            `INSERT INTO camera_composicao(id_camera,proporcao,recorte_zoom) VALUES($1,$2,$3)`, [cameraId, proporcao, zoom])
        await expect(compose('2:1')).rejects.toMatchObject({ code: '23514' })
        await expect(compose('1:1', 3.5)).rejects.toMatchObject({ code: '23514' })
        await expect(db.query(`INSERT INTO camera_frame(id_camera,origem,largura,altura,capturado_em) VALUES($1,'manual',10,10,now())`, [cameraId]))
            .rejects.toMatchObject({ code: '23514' })
        // ON DELETE CASCADE: apagar a câmera apaga a composição e o frame.
        await compose('1:1')
        await db.query(`INSERT INTO camera_frame(id_camera,url_externa,origem,largura,altura,capturado_em) VALUES($1,'https://x/y.jpg','manual',10,10,now())`, [cameraId])
        await db.query('DELETE FROM camera WHERE id_camera=$1', [cameraId])
        expect((await db.query('SELECT 1 FROM camera_composicao WHERE id_camera=$1', [cameraId])).rowCount).toBe(0)
        expect((await db.query('SELECT 1 FROM camera_frame WHERE id_camera=$1', [cameraId])).rowCount).toBe(0)
    })
})

describe('B7-02/B7-07 — rotas de composição e frame do gestor dono', () => {
    let adm: { id: string; token: string }
    let cli: { id: string; token: string }
    let outro: { id: string; token: string }
    let usr: { id: string; token: string }
    let comp: { arenaId: string; courtId: string; cameraId: string; otherCameraId: string }
    const url = (id: string, path = 'composition') => `/api/cameras/${id}/${path}`
    const valid = { aspectRatio: '4:5', crop: { x: 0.42, y: 0.55, zoom: 1.25 }, videoPosition: 'high', background: 'quadra', expectedVersion: null as number | null }

    beforeAll(async () => {
        Object.assign(process.env, s3Env)
        adm = await account('adm-composicao', '85966660001')
        cli = await account('cli-composicao', '85966660002')
        usr = await account('usr-composicao', '85966660003')
        outro = await account('outro-composicao', '85966660004')
        await db.query(`INSERT INTO administrador(id_usuario) SELECT id_usuario FROM usuario_auth WHERE id_auth=$1`, [adm.id])
        await db.query(`INSERT INTO gestor_arena(id_usuario,razao_social,cpf,endereco)
            SELECT id_usuario,'Arena Composição','98765432100','Rua Teste' FROM usuario_auth WHERE id_auth=$1`, [cli.id])
        await db.query(`INSERT INTO gestor_arena(id_usuario,razao_social,cpf,endereco)
            SELECT id_usuario,'Outra Arena','98765432111','Rua Outra' FROM usuario_auth WHERE id_auth=$1`, [outro.id])
        // Arena própria: o agentLastSeenAt não depende dos agentes criados (e revogados) pelas outras suítes.
        const ownArenaId = (await db.query(`INSERT INTO arena(id_gestor,nome,cidade,endereco)
            SELECT id_usuario,'Arena Composição','Fortaleza','Rua 3' FROM usuario_auth WHERE id_auth=$1 RETURNING id_arena`, [cli.id])).rows[0].id_arena
        const courtId = (await db.query(`INSERT INTO quadra(id_arena,nome) VALUES($1,'Quadra Composição') RETURNING id_quadra`, [ownArenaId])).rows[0].id_quadra
        const [cameraId, otherCameraId] = (await db.query(
            `INSERT INTO camera(id_quadra,identificador) VALUES($1,'COMP-1'),($1,'COMP-2') RETURNING id_camera`, [courtId])).rows.map(row => row.id_camera)
        comp = { arenaId: ownArenaId, courtId, cameraId, otherCameraId }
    })
    afterAll(() => { vi.restoreAllMocks(); clearS3Env() })

    it('só o gestor dono acessa as quatro rotas: sem sessão 401, ADM/USR/outro gestor 403, dono 200', async () => {
        const routes = [
            { method: 'GET', url: url(comp.cameraId) },
            { method: 'PUT', url: url(comp.cameraId), payload: valid },
            { method: 'DELETE', url: url(comp.cameraId) },
            { method: 'PUT', url: url(comp.cameraId, 'frame'), payload: { imageUrl: 'https://cdn.exemplo/f.jpg', width: 1920, height: 1080 } },
        ] as const
        for (const route of routes) {
            expect((await app.inject(route)).statusCode, `${route.method} ${route.url} sem sessão`).toBe(401)
            for (const who of [adm, usr, outro]) expect((await app.inject({ ...route, headers: bearer(who.token) })).statusCode, `${route.method} ${route.url}`).toBe(403)
        }
        // 403 do outro gestor não pode ter gravado nada; câmera inexistente segue 404.
        expect((await db.query('SELECT 1 FROM camera_composicao WHERE id_camera=$1', [comp.cameraId])).rowCount).toBe(0)
        expect((await app.inject({ url: url(randomUUID()), headers: bearer(outro.token) })).statusCode).toBe(404)
        expect((await app.inject({ url: url(comp.cameraId), headers: bearer(cli.token) })).statusCode).toBe(200)
    })

    it('câmera sem linha herda: inherited true, version null e padrões', async () => {
        const response = await app.inject({ url: url(comp.cameraId), headers: bearer(cli.token) })
        expect(response.statusCode, response.body).toBe(200)
        expect(response.json().data).toEqual({
            cameraId: comp.cameraId, inherited: true, aspectRatio: '16:9', crop: { x: 0.5, y: 0.5, zoom: 1 },
            videoPosition: 'center', background: 'padrao', version: null, updatedAt: null, updatedBy: null,
            applied: null, frame: null, agentLastSeenAt: null,
        })
        expect((await app.inject({ url: url(randomUUID()), headers: bearer(cli.token) })).statusCode).toBe(404)
        expect((await app.inject({ url: url('nao-e-uuid'), headers: bearer(cli.token) })).statusCode).toBe(400)
    })

    it('PUT cria a versão 1, incrementa a cada gravação e devolve números (não strings)', async () => {
        const headers = bearer(cli.token)
        const created = await app.inject({ method: 'PUT', url: url(comp.cameraId), headers, payload: valid })
        expect(created.statusCode, created.body).toBe(200)
        expect(created.json().data).toMatchObject({
            cameraId: comp.cameraId, inherited: false, aspectRatio: '4:5', crop: { x: 0.42, y: 0.55, zoom: 1.25 },
            videoPosition: 'high', background: 'quadra', version: 1, applied: null,
            updatedBy: { id: expect.any(String), name: 'cli-composicao' },
        })
        const again = await app.inject({ method: 'PUT', url: url(comp.cameraId), headers, payload: { ...valid, expectedVersion: 1, aspectRatio: '1:1', videoPosition: 'center' } })
        expect(again.json().data).toMatchObject({ version: 2, aspectRatio: '1:1', videoPosition: 'center' })
        expect((await db.query('SELECT posicao_video FROM camera_composicao WHERE id_camera=$1', [comp.cameraId])).rows[0].posicao_video).toBe('centro')
        expect((await app.inject({ url: url(comp.cameraId), headers })).json().data.version).toBe(2)
    })

    it('dois PUT com o mesmo expectedVersion: o segundo recebe 409 VERSION_CONFLICT e nada é gravado', async () => {
        const headers = bearer(cli.token)
        const first = await app.inject({ method: 'PUT', url: url(comp.cameraId), headers, payload: { ...valid, expectedVersion: 2, background: 'liso' } })
        expect(first.statusCode, first.body).toBe(200)
        const second = await app.inject({ method: 'PUT', url: url(comp.cameraId), headers, payload: { ...valid, expectedVersion: 2, background: 'padrao' } })
        expect(second.statusCode).toBe(409)
        expect(second.json().error.code).toBe('VERSION_CONFLICT')
        expect((await db.query('SELECT arte_fundo, versao FROM camera_composicao WHERE id_camera=$1', [comp.cameraId])).rows[0]).toEqual({ arte_fundo: 'liso', versao: 3 })
        // expectedVersion null com a linha já existente também conflita.
        expect((await app.inject({ method: 'PUT', url: url(comp.cameraId), headers, payload: valid })).statusCode).toBe(409)
        // Câmera sem linha com expectedVersion numérico: nada a atualizar.
        expect((await app.inject({ method: 'PUT', url: url(comp.otherCameraId), headers, payload: { ...valid, expectedVersion: 1 } })).statusCode).toBe(409)
        expect((await db.query('SELECT 1 FROM camera_composicao WHERE id_camera=$1', [comp.otherCameraId])).rowCount).toBe(0)
        expect((await app.inject({ method: 'PUT', url: url(randomUUID()), headers, payload: valid })).statusCode).toBe(404)
    })

    it('duas gravações simultâneas com o mesmo expectedVersion resultam em 200 e 409', async () => {
        const headers = bearer(cli.token)
        const responses = await Promise.all([1, 2].map(n => app.inject({ method: 'PUT', url: url(comp.otherCameraId), headers, payload: { ...valid, crop: { x: n / 10, y: 0.5, zoom: 1 } } })))
        expect(responses.map(item => item.statusCode).sort()).toEqual([200, 409])
    })

    it('valida cada campo (faixa, casas decimais, lista fechada) e exige todos', async () => {
        const headers = bearer(cli.token)
        const bad: Record<string, unknown>[] = [
            { ...valid, aspectRatio: '2:1' }, { ...valid, videoPosition: 'centro' }, { ...valid, background: 'neon' },
            { ...valid, crop: { x: -0.1, y: 0.5, zoom: 1 } }, { ...valid, crop: { x: 1.01, y: 0.5, zoom: 1 } },
            { ...valid, crop: { x: 0.5, y: 2, zoom: 1 } }, { ...valid, crop: { x: 0.5, y: 0.5, zoom: 0.99 } },
            { ...valid, crop: { x: 0.5, y: 0.5, zoom: 3.01 } }, { ...valid, crop: { x: 0.1234, y: 0.5, zoom: 1 } },
            { ...valid, crop: { x: 0.5, y: 0.5, zoom: 1.255 } }, { ...valid, expectedVersion: 0 }, { ...valid, expectedVersion: 'x' },
            { ...valid, extra: true },
        ]
        for (const field of ['aspectRatio', 'crop', 'videoPosition', 'background', 'expectedVersion']) {
            const { [field]: _omitted, ...partial } = valid as Record<string, unknown>
            bad.push(partial)
        }
        for (const payload of bad) {
            const response = await app.inject({ method: 'PUT', url: url(comp.cameraId), headers, payload })
            expect(response.statusCode, JSON.stringify(payload)).toBe(400)
            expect(response.json().error.code).toBe('VALIDATION_ERROR')
        }
    })

    it('documenta as rotas do admin no OpenAPI e esconde as do agente', async () => {
        const spec = (await app.inject({ url: '/api/openapi.json' })).json()
        expect(Object.keys(spec.paths['/api/cameras/{id}/composition']).sort()).toEqual(['delete', 'get', 'put'])
        expect(spec.paths['/api/cameras/{id}/frame']).toHaveProperty('put')
        expect(spec.paths['/api/cameras/{id}/composition'].put.responses).toHaveProperty('409')
        expect(Object.keys(spec.paths).filter(path => path.startsWith('/api/agent/cameras'))).toEqual([])
    })

    it('PUT /frame grava a key do frame manual, devolve URL assinada e valida a entrada', async () => {
        const { storage } = await import('../services/storage.js')
        const sign = vi.spyOn(storage, 'presignGet').mockImplementation(async key => `https://r2.test.invalid/${key}?assinatura`)
        const env = { ...process.env }
        Object.assign(process.env, s3Env)
        const headers = bearer(cli.token)
        const put = (cameraId: string, payload: object) => app.inject({ method: 'PUT', url: url(cameraId, 'frame'), headers, payload })
        try {
            const response = await put(comp.cameraId, { imageKey: 'images/frames/f.webp', width: 1920, height: 1080 })
            expect(response.statusCode, response.body).toBe(200)
            expect(response.json().data.frame).toEqual({ url: 'https://r2.test.invalid/images/frames/f.webp?assinatura', source: 'manual', width: 1920, height: 1080, capturedAt: expect.any(String) })
            // O frame não altera a versão da composição.
            expect(response.json().data.version).toBe(3)
            const imageKey = 'images/frames/f.webp'
            for (const payload of [
                { imageKey: 'images/courts/f.webp', width: 10, height: 10 }, { imageKey: 'images/frames/../x.webp', width: 10, height: 10 },
                { imageUrl: 'https://x/y.jpg', width: 10, height: 10 }, { imageKey, width: 0, height: 10 },
                { imageKey, width: 10 }, { imageKey, width: 10.5, height: 10 },
            ]) expect((await put(comp.cameraId, payload)).statusCode, JSON.stringify(payload)).toBe(400)
            expect((await put(randomUUID(), { imageKey, width: 10, height: 10 })).statusCode).toBe(404)
            // Frame sem composição própria: a câmera continua herdando, mas o editor já vê o frame.
            const only = await put(comp.otherCameraId, { imageKey: 'images/frames/g.webp', width: 640, height: 360 })
            expect(only.json().data.frame.source).toBe('manual')
        } finally {
            sign.mockRestore()
            process.env = env
        }
    })

    it('trocar o frame manual enfileira o objeto substituído', async () => {
        const { storage } = await import('../services/storage.js')
        const sign = vi.spyOn(storage, 'presignGet').mockResolvedValue('https://r2.test.invalid/assinada')
        const env = { ...process.env }
        Object.assign(process.env, s3Env)
        const headers = bearer(cli.token)
        const cameraId = (await db.query(`INSERT INTO camera(id_quadra,identificador) VALUES($1,'B7-M') RETURNING id_camera`, [comp.courtId])).rows[0].id_camera
        const queued = async (key: string) => (await db.query('SELECT motivo FROM object_deletion_job WHERE chave_objeto=$1', [key])).rows
        try {
            const put = (name: string) => app.inject({ method: 'PUT', url: url(cameraId, 'frame'), headers, payload: { imageKey: `images/frames/${name}.webp`, width: 640, height: 360 } })
            // Primeiro manual: nada anterior para enfileirar.
            expect((await put('primeiro')).statusCode).toBe(200)
            expect(await queued('images/frames/primeiro.webp')).toEqual([])
            // Segunda troca: o primeiro sai do bucket.
            expect((await put('segundo')).statusCode).toBe(200)
            expect(await queued('images/frames/primeiro.webp')).toEqual([{ motivo: 'frame_manual_substituido' }])
            // Reenviar a mesma key não enfileira a imagem que continua em uso.
            expect((await put('segundo')).statusCode).toBe(200)
            expect(await queued('images/frames/segundo.webp')).toEqual([])
        } finally {
            sign.mockRestore()
            process.env = env
            await db.query(`DELETE FROM object_deletion_job WHERE chave_objeto='images/frames/primeiro.webp'`)
            await db.query('DELETE FROM camera WHERE id_camera=$1', [cameraId])
        }
    })

    it('frame do agente sai como URL GET assinada e agentLastSeenAt vem dos agentes ativos', async () => {
        const { storage } = await import('../services/storage.js')
        const sign = vi.spyOn(storage, 'presignGet').mockResolvedValue('https://r2.test.invalid/frames/assinada')
        const key = `frames/${comp.arenaId}/${comp.cameraId}.jpg`
        await db.query(`UPDATE camera_frame SET chave_objeto=$2, url_externa=NULL, origem='agente' WHERE id_camera=$1`, [comp.cameraId, key])
        // Dois agentes ativos e um inativo mais recente: vale o máximo só dos ativos.
        await db.query(`INSERT INTO agente(id_arena,token_hash,ativo,ultimo_contato_em) VALUES
            ($1,repeat('a',64),true,'2026-12-01T10:00:00Z'),($1,repeat('b',64),true,'2026-12-02T10:00:00Z'),($1,repeat('c',64),false,'2026-12-03T10:00:00Z')`, [comp.arenaId])
        const response = await app.inject({ url: url(comp.cameraId), headers: bearer(cli.token) })
        expect(response.json().data.frame).toMatchObject({ url: 'https://r2.test.invalid/frames/assinada', source: 'agent' })
        expect(sign).toHaveBeenCalledWith(key, undefined)
        expect(response.json().data.agentLastSeenAt).toBe('2026-12-02T10:00:00.000Z')
    })

    it('DELETE volta a herdar, é idempotente e recomeçar a composição reinicia a versão em 1', async () => {
        const headers = bearer(cli.token)
        const removed = await app.inject({ method: 'DELETE', url: url(comp.cameraId), headers })
        expect(removed.statusCode, removed.body).toBe(200)
        expect(removed.json().message).toEqual(expect.any(String))
        const after = (await app.inject({ url: url(comp.cameraId), headers })).json().data
        expect(after).toMatchObject({ inherited: true, version: null, aspectRatio: '16:9', background: 'padrao', applied: null })
        expect((await app.inject({ method: 'DELETE', url: url(comp.cameraId), headers })).statusCode).toBe(200)
        expect((await app.inject({ method: 'DELETE', url: url(randomUUID()), headers })).statusCode).toBe(404)
        expect((await app.inject({ method: 'PUT', url: url(comp.cameraId), headers, payload: valid })).json().data.version).toBe(1)
    })
})

describe('B7-02 — URL pública das imagens (seção 9)', () => {
    let sender: { id: string; token: string }
    const png = async () => (await import('sharp')).default({ create: { width: 8, height: 8, channels: 3, background: '#336699' } }).png().toBuffer()
    const upload = async () => {
        const boundary = '----b702'
        const body = Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
            await png(), Buffer.from(`\r\n--${boundary}--\r\n`),
        ])
        return app.inject({ method: 'POST', url: '/api/uploads?context=avatar', headers: { ...bearer(sender.token), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body })
    }
    beforeAll(async () => { sender = await account('remetente-imagem', '85966660010') })
    afterAll(() => { vi.restoreAllMocks(); clearS3Env(); delete process.env.S3_PUBLIC_URL; delete process.env.S3_PUBLIC_BUCKET })

    it('sem S3_PUBLIC_URL responde 503 STORAGE_UNAVAILABLE; sem nada configurado também', async () => {
        const unconfigured = await upload()
        expect(unconfigured.statusCode).toBe(503)
        Object.assign(process.env, s3Env)
        delete process.env.S3_PUBLIC_URL
        const response = await upload()
        expect(response.statusCode, response.body).toBe(503)
        expect(response.json().error.code).toBe('STORAGE_UNAVAILABLE')
        // bucket público igual ao privado também é recusado
        Object.assign(process.env, { S3_PUBLIC_URL: 'https://cdn.exemplo', S3_PUBLIC_BUCKET: s3Env.S3_PRIVATE_BUCKET })
        expect((await upload()).statusCode).toBe(503)
    })

    it('com S3_PUBLIC_URL responde 201 e data.url começa pela base pública, não pelo S3_ENDPOINT', async () => {
        const { S3Client } = await import('@aws-sdk/client-s3')
        const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never)
        Object.assign(process.env, s3Env, { S3_PUBLIC_BUCKET: 'public-test', S3_PUBLIC_URL: 'https://cdn.exemplo/' })
        const response = await upload()
        expect(response.statusCode, response.body).toBe(201)
        const { url, key } = response.json().data
        expect(url.startsWith('https://cdn.exemplo/')).toBe(true)
        expect(url).toBe(`https://cdn.exemplo/${key}`)
        expect(url).not.toContain(s3Env.S3_ENDPOINT)
        expect(send).toHaveBeenCalled()
    })

    it('context=frame grava em images/frames/ e exige CLI ou ADM como a foto de quadra', async () => {
        const { S3Client } = await import('@aws-sdk/client-s3')
        const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never)
        Object.assign(process.env, s3Env, { S3_PUBLIC_BUCKET: 'public-test', S3_PUBLIC_URL: 'https://cdn.exemplo/' })
        const cli = await account('cli-frame', '85966660011')
        await db.query(`INSERT INTO gestor_arena(id_usuario,razao_social,cpf,endereco) SELECT id_usuario,'Arena Frame','12345678903','Rua 6' FROM usuario_auth WHERE id_auth=$1`, [cli.id])
        const boundary = '----b703'
        const body = Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="f.png"\r\nContent-Type: image/png\r\n\r\n`),
            await png(), Buffer.from(`\r\n--${boundary}--\r\n`),
        ])
        const uploadFrame = (headers: Record<string, string>) => app.inject({
            method: 'POST', url: '/api/uploads?context=frame',
            headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body,
        })
        // Mesma regra da foto de quadra: atleta não envia.
        expect((await uploadFrame(bearer(sender.token))).statusCode).toBe(403)
        const response = await uploadFrame(bearer(cli.token))
        expect(response.statusCode, response.body).toBe(201)
        const { url, key } = response.json().data
        expect(key).toMatch(/^images\/frames\/[0-9a-f-]{36}\.webp$/)
        // frame é privado: URL assinada, fora da base pública
        expect(url).toContain('X-Amz-Signature')
        expect(url).not.toContain('cdn.exemplo')
        expect(send).toHaveBeenCalled()
    })

    it('script de migração converte o frame manual em chave, sem tocar em URL externa', async () => {
        const { migrateManualFrames } = await import('../scripts/migrate-image-urls.js')
        const quadra = (await db.query(`INSERT INTO quadra(id_arena,nome) VALUES($1,'Quadra Frames') RETURNING id_quadra`, [arenaId])).rows[0].id_quadra
        const cameras = (await db.query(`INSERT INTO camera(id_quadra,identificador) VALUES($1,'F-1'),($1,'F-2') RETURNING id_camera`, [quadra])).rows.map(row => row.id_camera)
        await db.query(`INSERT INTO camera_frame(id_camera,url_externa,origem,largura,altura,capturado_em) VALUES
            ($1,'https://antigo.exemplo/images/frames/a.webp','manual',1,1,now()),($2,'https://outro.exemplo/images/frames/b.webp','manual',1,1,now())`, cameras)
        try {
            expect(await migrateManualFrames(db, ['https://antigo.exemplo/'])).toBe(1)
            expect(await migrateManualFrames(db, ['https://antigo.exemplo'])).toBe(0)
            expect((await db.query('SELECT chave_objeto, url_externa FROM camera_frame WHERE id_camera = ANY($1) ORDER BY chave_objeto', [cameras])).rows).toEqual([
                { chave_objeto: 'images/frames/a.webp', url_externa: null },
                { chave_objeto: null, url_externa: 'https://outro.exemplo/images/frames/b.webp' },
            ])
        } finally {
            await db.query('DELETE FROM quadra WHERE id_quadra=$1', [quadra])
        }
    })

    it('script de migração troca o prefixo antigo, é idempotente e não toca em outras URLs', async () => {
        const { migrateImageUrls } = await import('../scripts/migrate-image-urls.js')
        const old = 'https://r2.test.invalid'
        const novo = 'https://cdn.exemplo'
        const gestor = (await db.query('SELECT id_gestor FROM arena WHERE id_arena=$1', [arenaId])).rows[0].id_gestor
        const arena = (await db.query(`INSERT INTO arena(id_gestor,nome,cidade,endereco,foto_url) VALUES($1,'Arena Img','Fortaleza','Rua 4',$2) RETURNING id_arena`, [gestor, `${old}/images/arenas/a.webp`])).rows[0].id_arena
        const quadra = (await db.query(`INSERT INTO quadra(id_arena,nome,foto_url) VALUES($1,'Quadra Img',$2) RETURNING id_quadra`, [arena, `${old}/images/courts/b.webp`])).rows[0].id_quadra
        const sponsor = (await db.query(`INSERT INTO patrocinador(id_gestor,nome,foto_url,duracao,valor) VALUES($1,'Patroc Img',$2,5,1) RETURNING id_patrocinador`, [gestor, `${old}/images/sponsors/c.webp`])).rows[0].id_patrocinador
        const external = (await db.query(`INSERT INTO quadra(id_arena,nome,foto_url) VALUES($1,'Quadra Externa','https://outro.exemplo/images/x.webp') RETURNING id_quadra`, [arena])).rows[0].id_quadra
        const lookalike = (await db.query(`INSERT INTO quadra(id_arena,nome,foto_url) VALUES($1,'Quadra Parecida',$2) RETURNING id_quadra`, [arena, `${old}.evil/images/y.webp`])).rows[0].id_quadra
        await db.query(`UPDATE "user" SET image=$2 WHERE id=$1`, [sender.id, `${old}/images/avatars/${sender.id}/d.webp`])
        const read = async () => ({
            arena: (await db.query('SELECT foto_url FROM arena WHERE id_arena=$1', [arena])).rows[0].foto_url,
            quadra: (await db.query('SELECT foto_url FROM quadra WHERE id_quadra=$1', [quadra])).rows[0].foto_url,
            sponsor: (await db.query('SELECT foto_url FROM patrocinador WHERE id_patrocinador=$1', [sponsor])).rows[0].foto_url,
            external: (await db.query('SELECT foto_url FROM quadra WHERE id_quadra=$1', [external])).rows[0].foto_url,
            lookalike: (await db.query('SELECT foto_url FROM quadra WHERE id_quadra=$1', [lookalike])).rows[0].foto_url,
            avatar: (await db.query('SELECT image FROM "user" WHERE id=$1', [sender.id])).rows[0].image,
        })

        const first = await migrateImageUrls(db, `${old}/`, `${novo}/`)
        expect(first['arena.foto_url']).toBeGreaterThanOrEqual(1)
        const after = await read()
        expect(after).toEqual({
            arena: `${novo}/images/arenas/a.webp`, quadra: `${novo}/images/courts/b.webp`, sponsor: `${novo}/images/sponsors/c.webp`,
            external: 'https://outro.exemplo/images/x.webp', lookalike: `${old}.evil/images/y.webp`, avatar: `${novo}/images/avatars/${sender.id}/d.webp`,
        })
        // Segunda execução: nada muda.
        const second = await migrateImageUrls(db, old, novo)
        expect(Object.values(second).every(count => count === 0), JSON.stringify(second)).toBe(true)
        expect(await read()).toEqual(after)

        // Base nova que começa pelo prefixo antigo (…/bucket): a segunda execução também não reescreve.
        await db.query('UPDATE quadra SET foto_url=$2 WHERE id_quadra=$1', [quadra, `${old}/images/courts/b.webp`])
        expect((await migrateImageUrls(db, old, `${old}/bucket`))['quadra.foto_url']).toBe(1)
        expect((await migrateImageUrls(db, old, `${old}/bucket`))['quadra.foto_url']).toBe(0)
        expect((await read()).quadra).toBe(`${old}/bucket/images/courts/b.webp`)
    })
})
