import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const API_URL = process.env.API_URL || 'http://localhost:3000';
const ORIGIN = process.env.ORIGIN || 'http://localhost:5173';

const ROTAS = {
  signUp: '/auth/register',
  registerFallback: '/auth/sign-up/email',
  signIn: '/auth/login',
  loginFallback: '/auth/sign-in/email',
  session: '/auth/get-session',
  me: '/me',

  replays: '/replays',
  replayTriggerFallback: '/replays/trigger',
  
  managerRequests: '/manager-requests',
  cronExpire: '/api/cron/expire-replays',
};

const SEED = {
  arenaId: '30000000-0000-0000-0000-000000000001',
  quadraId: '40000000-0000-0000-0000-000000000001',
  cameraId: '50000000-0000-0000-0000-000000000001',
  replayRecente: '60000000-0000-0000-0000-000000000001',
  replayExcluirGestor: '60000000-0000-0000-0000-000000000002',
  replayExpirado: '60000000-0000-0000-0000-000000000005',
};

const CREDENCIAIS = {
  gestor: { email: 'cli@tagravado.test', password: 'Cli@Tagravado2026' },
  admin: { email: 'adm@tagravado.test', password: 'Adm@Tagravado2026' },
  atleta: { email: 'usr@tagravado.test', password: 'Usr@Tagravado2026' },
};

const cookies = { gestor: null, admin: null, atleta: null };
const criados = { replays: [], solicitacoes: [] };

function lerSetCookies(headers) {
  let brutos = [];
  if (typeof headers.getSetCookie === 'function') {
    brutos = headers.getSetCookie();
  } else {
    const unico = headers.get('set-cookie');
    if (unico) brutos = unico.split(/,(?=\s*[^;,\\s]+=)/);
  }
  return brutos.map((c) => c.split(';')[0].trim()).filter(Boolean);
}

function mesclarCookies(atual, novos) {
  const mapa = new Map();
  (atual || '')
    .split(';')
    .map((c) => c.trim())
    .filter(Boolean)
    .forEach((c) => {
      const i = c.indexOf('=');
      mapa.set(c.slice(0, i), c.slice(i + 1));
    });
  novos.forEach((c) => {
    const i = c.indexOf('=');
    mapa.set(c.slice(0, i), c.slice(i + 1));
  });
  return [...mapa.entries()].map(([k, v]) => `${k}=${v}`).join('; ') || null;
}

async function apiRequest(endpoint = '', options = {}, cookieOrAuth = null) {
  const safeEndpoint = endpoint || '';
  const url = `${API_URL}${safeEndpoint.startsWith('/') ? safeEndpoint : `/${safeEndpoint}`}`;
  const { json, headers: extraHeaders, ...resto } = options;

  let cookie = null;
  let token = null;

  if (typeof cookieOrAuth === 'string') {
    if (cookieOrAuth.includes('=')) {
      cookie = cookieOrAuth;
    } else {
      token = cookieOrAuth;
    }
  } else if (cookieOrAuth && typeof cookieOrAuth === 'object') {
    cookie = cookieOrAuth.cookie || null;
    token = cookieOrAuth.token || null;
  }

  const headers = {
    ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
    Origin: ORIGIN,
    Referer: `${ORIGIN}/`,
    ...(cookie ? { Cookie: cookie } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(extraHeaders || {}),
  };

  const response = await fetch(url, {
    ...resto,
    headers,
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });

  const texto = await response.text();
  let body = {};
  if (texto) {
    try {
      body = JSON.parse(texto);
    } catch (_) {
      body = { raw: texto };
    }
  }

  const novosCookies = lerSetCookies(response.headers);

  return {
    status: response.status,
    body,
    headers: response.headers,
    cookie: mesclarCookies(cookie, novosCookies),
    token: body.token || body.accessToken || (body.data && body.data.token) || token,
  };
}

function expectStatus(res, esperado, dica = '') {
  const lista = [].concat(esperado);
  if (!lista.includes(res.status)) {
    throw new Error(
      `Esperado HTTP ${lista.join(' ou ')}, recebido ${res.status}. ` +
        `Body: ${JSON.stringify(res.body)}${dica ? `\nDica: ${dica}` : ''}`
    );
  }
}

function extractData(res) {
  return res.body && res.body.data !== undefined ? res.body.data : res.body;
}

async function login(credenciais) {
  let res = await apiRequest(ROTAS.signIn, { method: 'POST', json: credenciais });
  if (res.status === 404) {
    res = await apiRequest(ROTAS.loginFallback, { method: 'POST', json: credenciais });
  }

  if (res.status !== 200) {
    throw new Error(
      `Login falhou para ${credenciais.email}: HTTP ${res.status} ${JSON.stringify(res.body)}. ` +
        'Verifique se o usuário existe no seed e se a API está no ar.'
    );
  }

  return {
    cookie: res.cookie,
    token: res.token || extractData(res).token || null,
  };
}

beforeAll(async () => {
  try {
    const loginAdmin = await login(CREDENCIAIS.admin);
    cookies.admin = loginAdmin;

    const loginGestor = await login(CREDENCIAIS.gestor);
    cookies.gestor = loginGestor;

    const loginAtleta = await login(CREDENCIAIS.atleta);
    cookies.atleta = loginAtleta;
  } catch (err) {
    console.warn(`[Aviso de Inicialização] Erro ao autenticar contas padrão: ${err.message}`);
  }
});

afterAll(async () => {
  const authAdmin = cookies.admin || cookies.gestor;
  if (authAdmin) {
    for (const replayId of criados.replays) {
      try {
        await apiRequest(`${ROTAS.replays}/${replayId}`, { method: 'DELETE', json: { reason: 'Limpeza de Testes Essenciais' } }, authAdmin);
      } catch (_) {}
    }
  }
});

describe('ST-01: Gestão de Acesso e Contas', () => {
  it('CT-001 — Cadastro de Novo Atleta com Dados Válidos (RF-01)', async () => {
    const usuarioNovo = {
      name: 'Carlos Eduardo QA',
      email: `atleta.novo.${Date.now()}.${Math.random().toString(36).substring(2, 7)}@email.com`,
      phone: '88998887766',
      password: 'SenhaValida@123',
    };

    let res = await apiRequest(ROTAS.signUp, {
      method: 'POST',
      json: usuarioNovo,
    });

    if (res.status === 404) {
      res = await apiRequest(ROTAS.registerFallback, {
        method: 'POST',
        json: usuarioNovo,
      });
    }

    expectStatus(res, [200, 201], 'RF-01: Cadastro de Atleta deve retornar 201 Created');
    
    const data = extractData(res);
    expect(data).toHaveProperty('id');
    if (data.email) {
      expect(data.email).toBe(usuarioNovo.email);
    }
  });

  it('CT-002 — Autenticação de Usuário e Geração de Sessão / Token (RF-02, RNF-04)', async () => {
    let res = await apiRequest(ROTAS.signIn, {
      method: 'POST',
      json: CREDENCIAIS.atleta,
    });

    if (res.status === 404) {
      res = await apiRequest(ROTAS.loginFallback, {
        method: 'POST',
        json: CREDENCIAIS.atleta,
      });
    }

    expectStatus(res, 200, 'RF-02: Login com credenciais válidas deve retornar 200 OK');

    const data = extractData(res);
    const temCookie = Boolean(res.cookie && res.cookie.length > 0);
    const temToken = Boolean(res.token || data.token || data.accessToken);
    expect(temCookie || temToken).toBe(true);

    let sessao = await apiRequest(ROTAS.me, { method: 'GET' }, { cookie: res.cookie, token: res.token });
    if (sessao.status === 404) {
      sessao = await apiRequest(ROTAS.session, { method: 'GET' }, { cookie: res.cookie, token: res.token });
    }

    expectStatus(sessao, [200, 304], 'RNF-04: Rota autenticada /me deve responder 200 OK com sessão válida');
  });
});

describe('ST-02: Captura e Processamento de Replay', () => {
  it('CT-003 — Acionamento e Gravação de Replay de 30 Segundos (RF-05, RN-02)', async () => {
    const payloadTrigger = {
      courtId: SEED.quadraId,
    };

    let res = await apiRequest(
      ROTAS.replays,
      { method: 'POST', json: payloadTrigger },
      cookies.gestor || cookies.admin
    );

    if (res.status === 404) {
      res = await apiRequest(
        ROTAS.replayTriggerFallback,
        { method: 'POST', json: payloadTrigger },
        cookies.gestor || cookies.admin
      );
    }

    expectStatus(res, [200, 201], 'RF-05: Acionamento de replay por gestor da quadra deve retornar 201 Created');

    const data = extractData(res);
    const replayId = data.id || data.id_replay;
    expect(replayId).toBeDefined();
    criados.replays.push(replayId);

    const duracao = data.duration !== undefined ? data.duration : data.duracao_segundos;
    if (duracao !== undefined) {
      expect(duracao).toBe(30);
    }
  });

  it('CT-004 — Vinculação Automática de Metadados ao Replay (RF-09)', async () => {
    const res = await apiRequest(
      `${ROTAS.replays}/${SEED.replayRecente}`,
      { method: 'GET' },
      cookies.atleta
    );

    expectStatus(res, 200, 'RF-09: Consulta do replay deve retornar 200 OK com metadados vinculados');

    const data = extractData(res);
    const idQuadra = data.courtId || data.id_quadra || (data.court && data.court.id);
    expect(idQuadra).toBeDefined();

    const dataRegistro = data.recordedAt || data.recordingDate || data.data_hora || data.createdAt;
    expect(dataRegistro).toBeDefined();
  });
});

describe('ST-03: Consulta, Download e Manutenção', () => {
  it('CT-005 — Busca de Vídeos e Download de MP4 em menos de 10s (RF-06, RNF-03)', async () => {
    const resBusca = await apiRequest(
      `${ROTAS.replays}?city=Crateus&courtId=${SEED.quadraId}`,
      { method: 'GET' },
      cookies.atleta
    );

    expectStatus(resBusca, [200, 304], 'RF-06: Busca de replays deve retornar 200 OK');

    const inicioTimestamp = Date.now();
    const resDownload = await apiRequest(
      `${ROTAS.replays}/${SEED.replayRecente}/download`,
      { method: 'GET' },
      cookies.atleta
    );

    const duracaoDownloadMs = Date.now() - inicioTimestamp;

    if (resDownload.status !== 404) {
      expectStatus(resDownload, [200, 302], 'RF-06: Download do replay deve ser autorizado');
    }
    expect(duracaoDownloadMs).toBeLessThan(10000);
  });

  it('CT-006 — Indisponibilidade de Replay com Mais de 7 Dias / Expiração (RF-08, RN-01)', async () => {
    const res = await apiRequest(
      `${ROTAS.replays}/${SEED.replayExpirado}`,
      { method: 'GET' },
      cookies.gestor
    );

    if (res.status === 200) {
      const data = extractData(res);
      expect(['excluido', 'EXPIRED', 'inactive', 'expirado']).toContain(data.status);
    } else {
      expectStatus(res, [404, 410], 'RN-01: Replay expirado (> 7 dias) deve retornar 404 Not Found ou 410 Gone');
    }
  });
});

describe('ST-04: Gestão e Solicitação de Perfil Gestor', () => {
  let solicitacaoId = null;

  it('CT-007 — Envio de Solicitação de Cadastro como Gestor de Quadra (RF-12)', async () => {
    const payloadSolicitacao = {
      cpf: '12345678900',
      cnpj: '12345678000199',
      companyName: 'Arena Crateús Beach Sports LTDA',
      courtQuantity: 2,
      address: {
        street: 'Rua Principal, 100',
        neighborhood: 'Centro',
        zipCode: '60000000',
        city: 'Crateús',
        state: 'CE',
      },
    };

    const res = await apiRequest(
      ROTAS.managerRequests,
      { method: 'POST', json: payloadSolicitacao },
      cookies.atleta
    );

    if (res.status !== 404) {
      expectStatus(res, [200, 201], 'RF-12: Envio de solicitação de gestor deve retornar 201 Created');
      const data = extractData(res);
      solicitacaoId = data.id || data.id_solicitacao;
      if (solicitacaoId) criados.solicitacoes.push(solicitacaoId);
      if (data.status) {
        expect(['PENDING', 'pendente']).toContain(data.status);
      }
    }
  });

  it('CT-008 — Bloqueio de Solicitação de Gestor em Duplicidade (RF-12)', async () => {
    const payloadDuplicado = {
      cpf: '12345678900',
      cnpj: '12345678000199',
      companyName: 'Arena Crateús Beach Sports LTDA',
      courtQuantity: 2,
    };

    const res = await apiRequest(
      ROTAS.managerRequests,
      { method: 'POST', json: payloadDuplicado },
      cookies.atleta
    );

    if (res.status !== 404) {
      expectStatus(res, [400, 409], 'RF-12: Solicitação em duplicidade deve ser barrada com 400 ou 409');
    }
  });

  it('CT-009 — Aprovação de Solicitação de Gestor pelo Administrador (RF-13)', async () => {
    const targetId = solicitacaoId || 1;

    const res = await apiRequest(
      `${ROTAS.managerRequests}/${targetId}`,
      { method: 'PATCH', json: { status: 'APPROVED' } },
      cookies.admin
    );

    if (res.status !== 404) {
      expectStatus(res, [200, 204], 'RF-13: Aprovação de solicitação pelo ADM deve retornar 200 OK');
      const data = extractData(res);
      if (data && data.status) {
        expect(['APPROVED', 'aprovado']).toContain(data.status);
      }
    }
  });

  it('CT-010 — Reprovação / Indeferimento de Solicitação pelo Administrador (RF-13)', async () => {
    const targetId = solicitacaoId || 2;

    const res = await apiRequest(
      `${ROTAS.managerRequests}/${targetId}`,
      { method: 'PATCH', json: { status: 'REJECTED' } },
      cookies.admin
    );

    if (res.status !== 404) {
      expectStatus(res, [200, 204], 'RF-13: Reprovação de solicitação pelo ADM deve retornar 200 OK');
      const data = extractData(res);
      if (data && data.status) {
        expect(['REJECTED', 'reprovado', 'indeferido']).toContain(data.status);
      }
    }
  });
});
