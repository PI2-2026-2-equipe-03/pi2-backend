import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { agentController } from "../controllers/agent.controller.js";
import { registerErrorHandler } from "../http/errors.js";

vi.mock("../middlewares/require-agent.js", () => ({
  requireAgent: async (request: { agent?: unknown }) => { request.agent = { arenaId: ARENA }; },
  assertAgentArena: () => {},
}));

vi.mock("../services/storage.js", async importOriginal => ({
  ...(await importOriginal<object>()),
  storage: {
    isConfigured: () => true,
    exists: vi.fn(async () => ({ ok: true, size: 90_000 })),
  },
}));

const ARENA = "30000000-0000-0000-0000-000000000001";
const CAMERA = "50000000-0000-0000-0000-000000000001";
const KEY = `frames/${ARENA}/${CAMERA}.jpg`;
const HOUR = 3_600_000;
// capturado_em dentro do futuro permitido (tolerância de 5 min) e dentro da retenção.
const capture = (ageMs: number) => ({ largura: 1920, altura: 1080, capturado_em: new Date(Date.now() - ageMs).toISOString() });
const ok = (rows: unknown[] = []) => ({ rowCount: rows.length, rows });
const cameraRow = { rowCount: 1, rows: [{ id: CAMERA, arenaId: ARENA }] };

async function criarApp(query: ReturnType<typeof vi.fn>) {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  app.decorate("pg", {
    query,
    connect: async () => ({ query, release: async () => {} }),
  } as any);
  await app.register(agentController);
  await app.ready();
  return app;
}

// Ordem das consultas: SELECT da câmera (loadCamera, via app.pg.query), depois as do client da transação.
function manualRow(ageMs: number, url: string | null) {
  return { url_externa: url, origem: "manual", capturado_em: new Date(Date.now() - ageMs) };
}
const agenteRow = { url_externa: null, origem: "agente", capturado_em: new Date(Date.now() - HOUR) };

describe("POST /agent/cameras/:id/frame/complete — regra das 24 h do frame manual (pg falso)", () => {
  beforeEach(() => { process.env.S3_PUBLIC_URL = "https://cdn.exemplo"; });
  afterEach(() => { delete process.env.S3_PUBLIC_URL; vi.restoreAllMocks(); });

  it("não atualiza a linha e responde ignorado com manual capturado há 23 h 59 min", async () => {
    const query = vi.fn().mockResolvedValue(ok())
      .mockResolvedValueOnce(cameraRow)
      .mockResolvedValueOnce(ok()) // BEGIN
      .mockResolvedValueOnce(ok([manualRow(23 * HOUR + 59 * 60_000, "https://cdn.exemplo/images/frames/atual.webp")]));
    const app = await criarApp(query);
    const response = await app.inject({ method: "POST", url: `/agent/cameras/${CAMERA}/frame/complete`, payload: capture(HOUR) });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ capturado_em: expect.any(String), ignorado: true, motivo: "frame_manual_recente" });
    // Só BEGIN, FOR UPDATE e COMMIT: nenhum upsert nem enfileiramento.
    expect(query.mock.calls.map(call => call[0])).toEqual([
      expect.stringContaining("SELECT c.id_camera"),
      "BEGIN",
      expect.stringContaining("FOR UPDATE"),
      "COMMIT",
    ]);
    await app.close();
  });

  it("substitui o manual capturado há 24 h 01 min e enfileira a chave antiga", async () => {
    const query = vi.fn().mockResolvedValue(ok())
      .mockResolvedValueOnce(cameraRow)
      .mockResolvedValueOnce(ok()) // BEGIN
      .mockResolvedValueOnce(ok([manualRow(24 * HOUR + 60_000, "https://cdn.exemplo/images/frames/antigo.webp")]));
    const app = await criarApp(query);
    const response = await app.inject({ method: "POST", url: `/agent/cameras/${CAMERA}/frame/complete`, payload: capture(HOUR) });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ capturado_em: expect.any(String) });
    const enqueue = query.mock.calls.find(call => String(call[0]).includes("INSERT INTO object_deletion_job"));
    expect(enqueue).toBeTruthy();
    expect(enqueue![1]).toEqual(["images/frames/antigo.webp", "frame_manual_substituido"]);
    const upsert = query.mock.calls.find(call => String(call[0]).includes("INSERT INTO camera_frame"));
    expect(upsert![1]).toContain(KEY);
    await app.close();
  });

  it("substitui o manual antigo sem enfileirar quando a URL não é de frames gerenciados", async () => {
    const query = vi.fn().mockResolvedValue(ok())
      .mockResolvedValueOnce(cameraRow)
      .mockResolvedValueOnce(ok()) // BEGIN
      .mockResolvedValueOnce(ok([manualRow(48 * HOUR, "https://outro.exemplo/f.jpg")]));
    const app = await criarApp(query);
    const response = await app.inject({ method: "POST", url: `/agent/cameras/${CAMERA}/frame/complete`, payload: capture(HOUR) });
    expect(response.statusCode, response.body).toBe(200);
    expect(query.mock.calls.some(call => String(call[0]).includes("object_deletion_job"))).toBe(false);
    await app.close();
  });

  it("substitui o frame do agente sem enfileirar nada", async () => {
    const query = vi.fn().mockResolvedValue(ok())
      .mockResolvedValueOnce(cameraRow)
      .mockResolvedValueOnce(ok()) // BEGIN
      .mockResolvedValueOnce(ok([agenteRow]));
    const app = await criarApp(query);
    const response = await app.inject({ method: "POST", url: `/agent/cameras/${CAMERA}/frame/complete`, payload: capture(HOUR) });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ capturado_em: expect.any(String) });
    expect(query.mock.calls.some(call => String(call[0]).includes("object_deletion_job"))).toBe(false);
    await app.close();
  });
});
