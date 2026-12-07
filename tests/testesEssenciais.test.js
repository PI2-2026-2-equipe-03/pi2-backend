import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const API_URL = process.env.API_URL || 'http://localhost:3000/api';
const ORIGIN = process.env.ORIGIN || 'http://localhost:5173';
const VERIFICAR_ARQUIVO = process.env.VERIFICAR_ARQUIVO !== 'false';

const ROTAS = {
  health: '/health',
  register: '/auth/register',
  login: '/auth/login',
  me: '/me',
  replays: '/replays',
  managerRequests: '/manager-requests',
};

const SEED = {
  quadraId: '40000000-0000-0000-0000-000000000001',
  cidadeDaQuadra: 'Belém',
  replayRecente: '60000000-0000-0000-0000-000000000001',
  replayExpirado: '61000000-0000-0000-0000-000000000005',
};

const CREDENCIAIS = {
  admin: { email: 'adm@tagravado.test', password: 'Adm@Tagravado2026' },
  gestor: { email: 'cli@tagravado.test', password: 'Cli@Tagravado2026' }, 
  atleta: { email: 'usr@tagravado.test', password: 'Usr@Tagravado2026' },
};

const PERFIS = { admin: 'ADM', gestor: 'CLI', atleta: 'USR' };

async function apiRequest(endpoint, { json, ...opcoes } = {}, sessao = null) {
  const response = await fetch(`${API_URL}${endpoint}`, {
    ...opcoes,
    headers: {
      Origin: ORIGIN,
      ...(json !== undefined && { 'Content-Type': 'application/json' }),
      ...(sessao && { Authorization: `Bearer ${sessao.token}` }),
    },
    ...(json !== undefined && { body: JSON.stringify(json) }),
  });

  const texto = await response.text();
  let body = {};
  if (texto) {
    try {
      body = JSON.parse(texto);
    } catch {
      body = { raw: texto.slice(0, 200) };
    }
  }

  if (response.status === 404 && /^Route .+ not found$/.test(body.message ?? '')) {
    throw new Error(`ROTA INEXISTENTE em ${API_URL}: ${body.message}`);
  }

  return { status: response.status, body };
}

function expectStatus(res, esperado, dica = '') {
  if (res.status !== esperado) {
    throw new Error(
      `Esperado HTTP ${esperado}, recebido ${res.status}. ` +
        `Body: ${JSON.stringify(res.body)}${dica ? `\nDica: ${dica}` : ''}`
    );
  }
}

function expectErro(res, status, code, dica) {
  expectStatus(res, status, dica);
  expect(res.body.error?.code).toBe(code);
}

const digitos = (qtd) =>
  Array.from({ length: qtd }, () => Math.floor(Math.random() * 10)).join('');

function novoUsuario() {
  const password = 'SenhaValida@123';
  return {
    name: 'Carlos Eduardo QA',
    email: `atleta.${Date.now()}.${digitos(5)}@email.com`,
    phone: `889${digitos(8)}`, // o telefone também precisa ser único
    password,
    confirmPassword: password,
  };
}

const novaSolicitacao = () => ({
  cpf: digitos(11),
  cnpj: digitos(14),
  companyName: 'Arena Crateús Beach Sports LTDA',
  courtQuantity: 2,
  address: {
    street: 'Rua Principal, 100',
    neighborhood: 'Centro',
    zipCode: '63700000',
    city: 'Crateús',
    state: 'CE',
  },
});

async function login({ email, password }) {
  const res = await apiRequest(ROTAS.login, { method: 'POST', json: { email, password } });
  expectStatus(res, 200, `Login de ${email}. A conta existe? (5 falhas bloqueiam por 15 min)`);
  expect(res.body.token).toBeTruthy();
  return { token: res.body.token, user: res.body.user };
}

async function criarAtletaLogado() {
  const usuario = novoUsuario();
  const res = await apiRequest(ROTAS.register, { method: 'POST', json: usuario });
  expectStatus(res, 201, 'Cadastro do atleta auxiliar');
  return login(usuario);
}

const enviarSolicitacao = (sessao, json) =>
  apiRequest(ROTAS.managerRequests, { method: 'POST', json }, sessao);

const analisarSolicitacao = (id, status, sessao) =>
  apiRequest(`${ROTAS.managerRequests}/${id}`, { method: 'PATCH', json: { status } }, sessao);

async function criarSolicitacaoPendente() {
  const res = await enviarSolicitacao(await criarAtletaLogado(), novaSolicitacao());
  expectStatus(res, 201, 'Criação da solicitação auxiliar');
  return res.body.id;
}

const sessoes = {};
const replaysCriados = [];

beforeAll(async () => {
  const health = await apiRequest(ROTAS.health);
  expectStatus(health, 200, `A API do TaGravado está rodando em ${API_URL}?`);

  for (const [perfil, credenciais] of Object.entries(CREDENCIAIS)) {
    sessoes[perfil] = await login(credenciais);
  }
}, 30000);

afterAll(async () => {
  for (const id of replaysCriados) {
    try {
      const res = await apiRequest(
        `${ROTAS.replays}/${id}`,
        { method: 'DELETE', json: { reason: 'Limpeza de Testes Essenciais' } },
        sessoes.admin
      );
      expectStatus(res, 200);
    } catch (err) {
      console.warn(`Não foi possível remover o replay ${id}: ${err.message}`);
    }
  }
});

describe('ST-01: Gestão de Acesso e Contas', () => {
  it('CT-001: Cadastro de novo atleta com dados válidos (RF-01)', async () => {
    const usuario = novoUsuario();
    const res = await apiRequest(ROTAS.register, { method: 'POST', json: usuario });

    expectStatus(res, 201, 'RF-01: cadastro de atleta');
    expect(res.body.id).toBeDefined();
    expect(res.body.email).toBe(usuario.email);
    expect(res.body.role).toBe('USER');
  });

  it('CT-002: Autenticação e sessão (RF-02, RNF-04)', async () => {
    for (const [perfil, role] of Object.entries(PERFIS)) {
      const res = await apiRequest(ROTAS.me, {}, sessoes[perfil]);
      expectStatus(res, 200, `RNF-04: /me do perfil ${perfil}`);
      expect(res.body.data.email).toBe(CREDENCIAIS[perfil].email);
      expect(res.body.data.role).toBe(role);
    }
  });
});

describe('ST-02: Captura e Processamento de Replay', () => {
  it('CT-003: Acionamento de replay de 30 segundos (RF-05, RN-02)', async () => {
    const res = await apiRequest(
      ROTAS.replays,
      { method: 'POST', json: { courtId: SEED.quadraId } },
      sessoes.gestor
    );

    expectStatus(res, 201, 'RF-05: 403 = gestor não é dono da quadra; 409 = aguarde 10s');
    replaysCriados.push(res.body.data.id);
    expect(res.body.data.courtId).toBe(SEED.quadraId);
    expect(res.body.data.duration).toBe(30);
    expect(res.body.data.status).toBe('pendente');
  });

  it('CT-004: Metadados vinculados ao replay (RF-09)', async () => {
    const res = await apiRequest(`${ROTAS.replays}/${SEED.replayRecente}`, {}, sessoes.atleta);

    expectStatus(res, 200, 'RF-09: 404 pode ser replay da seed já expirado');
    expect(res.body.data.court.id).toBe(SEED.quadraId);
    expect(res.body.data.recordedAt).toBeDefined();
    expect(res.body.data.duration).toBe(30);
  });
});

describe('ST-03: Consulta, Download e Manutenção', () => {
  it('CT-005: Busca de vídeos e download em menos de 10s (RF-06, RNF-03)', async () => {
    const filtros = new URLSearchParams({ city: SEED.cidadeDaQuadra, courtId: SEED.quadraId });
    const busca = await apiRequest(`${ROTAS.replays}?${filtros}`, {}, sessoes.atleta);

    expectStatus(busca, 200, 'RF-06: busca de replays');
    expect(busca.body.data.map((r) => r.id)).toContain(SEED.replayRecente);

    const inicio = Date.now();
    const res = await apiRequest(
      `${ROTAS.replays}/${SEED.replayRecente}/download`,
      {},
      sessoes.atleta
    );
    expectStatus(res, 200, 'RF-06: link de download');
    expect(res.body.data.format).toBe('MP4');
    expect(res.body.data.downloadUrl).toBeTruthy();

    if (VERIFICAR_ARQUIVO) {
      const arquivo = await fetch(new URL(res.body.data.downloadUrl, API_URL));
      expect(arquivo.status).toBe(200);
      expect((await arquivo.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
    expect(Date.now() - inicio).toBeLessThan(10000);
  }, 20000);

  it('CT-006: Replay com mais de 7 dias indisponível (RF-08, RN-01)', async () => {
    const res = await apiRequest(`${ROTAS.replays}/${SEED.replayExpirado}`, {}, sessoes.atleta);
    expectErro(res, 404, 'NOT_FOUND', 'RN-01: replay expirado');
  });
});

describe('ST-04: Gestão e Solicitação de Perfil Gestor', () => {
  const payload = novaSolicitacao();
  let solicitante;

  beforeAll(async () => {
    solicitante = await criarAtletaLogado();
  });

  it('CT-007: Envio de solicitação de gestor (RF-12)', async () => {
    const res = await enviarSolicitacao(solicitante, payload);

    expectStatus(res, 201, 'RF-12: envio de solicitação');
    expect(typeof res.body.id).toBe('number');
    expect(res.body.status).toBe('PENDING');
  });

  it('CT-008: Bloqueio de solicitação em duplicidade (RF-12)', async () => {
    const res = await enviarSolicitacao(solicitante, payload);
    expectErro(res, 409, 'CONFLICT', 'RF-12: duplicidade');
  });

  it('CT-009: Aprovação pelo administrador (RF-13)', async () => {
    const id = await criarSolicitacaoPendente();
    const res = await analisarSolicitacao(id, 'APPROVED', sessoes.admin);

    expectStatus(res, 200, 'RF-13: aprovação');
    expect(res.body.status).toBe('APPROVED');
  });

  it('CT-010: Reprovação pelo administrador (RF-13)', async () => {
    const id = await criarSolicitacaoPendente();
    const res = await analisarSolicitacao(id, 'REJECTED', sessoes.admin);

    expectStatus(res, 200, 'RF-13: reprovação');
    expect(res.body.status).toBe('REJECTED');
  });
});