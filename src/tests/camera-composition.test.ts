import { describe, it, expect, vi } from "vitest";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { cameraCompositionController } from "../controllers/camera-composition.controller.js";
import { registerErrorHandler } from "../http/errors.js";

vi.mock("../middlewares/require-auth.js", () => ({
  requireAuth: async (request: { authUser?: { id: string } }) => { request.authUser = { id: "auth-cli" }; },
}));
vi.mock("../middlewares/require-role.js", () => ({ requireRole: () => async () => {} }));

const CAMERA = "50000000-0000-0000-0000-000000000001";
const valid = { aspectRatio: "4:5", crop: { x: 0.42, y: 0.55, zoom: 1.25 }, videoPosition: "high", background: "ondas", expectedVersion: 3 };

async function criarApp(query: ReturnType<typeof vi.fn>) {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  app.decorate("pg", { query } as any);
  await app.register(cameraCompositionController);
  await app.ready();
  return app;
}

describe("PUT /cameras/:id/composition (pg falso)", () => {
  it("recusa corpo sem expectedVersion ou com valor fora da faixa, sem gravar (só a consulta de posse)", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [{ owner: true }] });
    const app = await criarApp(query);
    const { expectedVersion: _omit, ...semVersao } = valid;
    for (const payload of [semVersao, { ...valid, crop: { x: 1.5, y: 0.5, zoom: 1 } }, { ...valid, aspectRatio: "2:1" }, { ...valid, videoPosition: "alto" }]) {
      const response = await app.inject({ method: "PUT", url: `/cameras/${CAMERA}/composition`, payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("VALIDATION_ERROR");
    }
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls.every(([sql]) => /^\s*SELECT EXISTS/.test(sql))).toBe(true);
    await app.close();
  });

  it("responde 409 VERSION_CONFLICT quando o UPDATE condicional não afeta linha, em uma só gravação", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ owner: true }] })   // câmera existe e é do gestor
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });    // UPDATE ... WHERE versao = $9
    const app = await criarApp(query);
    const response = await app.inject({ method: "PUT", url: `/cameras/${CAMERA}/composition`, payload: valid });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("VERSION_CONFLICT");
    expect(query).toHaveBeenCalledTimes(2);
    const [sql, params] = query.mock.calls[1]!;
    expect(sql).toMatch(/UPDATE camera_composicao[\s\S]*WHERE id_camera = \$1 AND versao = \$9/);
    expect(params).toContain("alto");
    expect(params.at(-1)).toBe(3);
    await app.close();
  });

  it("usa INSERT ... ON CONFLICT DO NOTHING quando expectedVersion é null", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ owner: true }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });
    const app = await criarApp(query);
    const response = await app.inject({ method: "PUT", url: `/cameras/${CAMERA}/composition`, payload: { ...valid, expectedVersion: null } });
    expect(response.statusCode).toBe(409);
    expect(query.mock.calls[1]![0]).toMatch(/INSERT INTO camera_composicao[\s\S]*ON CONFLICT \(id_camera\) DO NOTHING/);
    await app.close();
  });
});

describe("GET /cameras/:id/composition (pg falso)", () => {
  it("converte NUMERIC e traduz a posição do vídeo para o contrato público", async () => {
    const query = vi.fn().mockResolvedValueOnce({ rowCount: 1, rows: [{ owner: true }] }).mockResolvedValueOnce({ rowCount: 1, rows: [{
      cameraId: CAMERA, inherited: false, proporcao: "4:5", x: 0.42, y: 0.55, zoom: 1.25, posicao_video: "alto", arte_fundo: "ondas",
      versao: 2, atualizado_em: new Date("2026-12-01T10:00:00Z"), updatedById: null, updatedByName: null,
      versao_aplicada: 1, aplicada_em: new Date("2026-12-01T11:00:00Z"),
      origem: "manual", chave_objeto: null, url_externa: "https://cdn.exemplo/f.jpg", largura: 1920, altura: 1080,
      capturado_em: new Date("2026-12-01T09:00:00Z"), agentLastSeenAt: null,
    }] });
    const app = await criarApp(query);
    const response = await app.inject(`/cameras/${CAMERA}/composition`);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().data).toMatchObject({
      videoPosition: "high", crop: { x: 0.42, y: 0.55, zoom: 1.25 }, version: 2,
      applied: { version: 1, at: "2026-12-01T11:00:00.000Z" },
      frame: { url: "https://cdn.exemplo/f.jpg", source: "manual", width: 1920, height: 1080 },
    });
    await app.close();
  });
});

describe("posse da câmera (pg falso)", () => {
  it("outro gestor recebe 403 em GET, PUT, DELETE e PUT frame, sem gravar nada", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [{ owner: false }] });
    const app = await criarApp(query);
    const routes = [
      { method: "GET", url: `/cameras/${CAMERA}/composition` },
      { method: "PUT", url: `/cameras/${CAMERA}/composition`, payload: valid },
      { method: "DELETE", url: `/cameras/${CAMERA}/composition` },
      { method: "PUT", url: `/cameras/${CAMERA}/frame`, payload: { imageKey: "images/frames/x.webp", width: 1920, height: 1080 } },
    ] as const;
    for (const route of routes) {
      const response = await app.inject(route);
      expect(response.statusCode, `${route.method} ${route.url}`).toBe(403);
    }
    // só a consulta de posse; nenhuma escrita
    expect(query).toHaveBeenCalledTimes(routes.length);
    expect(query.mock.calls.every(([sql]) => /^\s*SELECT EXISTS/.test(sql))).toBe(true);
    await app.close();
  });

  it("câmera inexistente continua 404", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 0, rows: [] });
    const app = await criarApp(query);
    expect((await app.inject(`/cameras/${CAMERA}/composition`)).statusCode).toBe(404);
    await app.close();
  });
});
