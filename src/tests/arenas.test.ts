
import { describe, it, expect, vi } from "vitest";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'
import { arenasController } from "../controllers/arenas.controller.js";
import { registerErrorHandler } from "../http/errors.js";

// O cadastro exige sessão e perfil; aqui o usuário autenticado é simulado.
vi.mock("../middlewares/require-auth.js", () => ({
  requireAuth: async (request: { authUser?: { id: string } }) => { request.authUser = { id: "auth-gestor" }; },
}));
vi.mock("../middlewares/require-role.js", () => ({ requireRole: () => async () => {} }));

describe("GET /arenas", () => {
  async function criarApp() {
    const app = Fastify();

    app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);

    const query = vi.fn().mockResolvedValue({
      rows: [{
        id: "30000000-0000-0000-0000-000000000001",
        codigo: "ARENA-7K3P",
        clienteId: "10000000-0000-0000-0000-000000000001",
        nome: "Arena Mendes",
        cidade: "Belém",
        endereco: "Av. Nazaré, 100",
        fotoUrl: null,
      }],
    });

    app.decorate("pg", { query } as any);
    await app.register(arenasController);
    await app.ready();

    return { app, query };
  }

  it("retorna HTTP 200 e a lista de arenas", async () => {
    const { app } = await criarApp();

    try {
      const response = await app.inject("/arenas");

      expect(response.statusCode).toBe(200);
      expect(response.json().data).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("aplica filtro por cidade", async () => {
    const { app, query } = await criarApp();

    try {
      const response = await app.inject("/arenas?cidade=Bel%C3%A9m");

      expect(response.statusCode).toBe(200);
      expect(response.json().data).toHaveLength(1);
      expect(response.json().data[0].cidade).toBe("Belém");
      // Verifica que o filtro foi passado corretamente (sem acoplar à assinatura completa)
      expect(query).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining(["Belém", null])
      );
    } finally {
      await app.close();
    }
  });

  it("aplica filtro por nome", async () => {
    const { app, query } = await criarApp();

    try {
      const response = await app.inject("/arenas?q=Mendes");

      expect(response.statusCode).toBe(200);
      expect(response.json().data).toHaveLength(1);
      expect(response.json().data[0].nome).toBe("Arena Mendes");
      // Verifica que o filtro foi passado corretamente (sem acoplar à assinatura completa)
      expect(query).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining([null, "Mendes"])
      );
    } finally {
      await app.close();
    }
  });

  it("combina os dois filtros", async () => {
    const { app, query } = await criarApp();

    try {
      const response = await app.inject("/arenas?cidade=Bel%C3%A9m&q=Mendes");

      expect(response.statusCode).toBe(200);
      expect(response.json().data).toHaveLength(1);
      expect(response.json().data[0].cidade).toBe("Belém");
      expect(response.json().data[0].nome).toBe("Arena Mendes");
      // Verifica que os filtros foram passados corretamente (sem acoplar à assinatura completa)
      expect(query).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining(["Belém", "Mendes"])
      );
    } finally {
      await app.close();
    }
  });
});

describe("POST /arenas", () => {
  const gestorId = "10000000-0000-0000-0000-000000000001";
  const body = { nome: "Arena Nova", cidade: "Belém", endereco: "Rua Nova, 1" };
  const created = { id: "30000000-0000-0000-0000-000000000099", codigo: "ARENA-7K3P", clienteId: gestorId, ...body, fotoUrl: null };
  const codeCollision = Object.assign(new Error("duplicate key"), { code: "23505", constraint: "uq_arena_codigo" });

  // Respostas na ordem das consultas: perfil do usuário, existência do gestor e INSERTs.
  async function criarApp(...inserts: Array<object | Error>) {
    const app = Fastify();
    registerErrorHandler(app);
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: gestorId, codigo: "CLI" }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] });
    for (const insert of inserts) {
      if (insert instanceof Error) query.mockRejectedValueOnce(insert);
      else query.mockResolvedValueOnce({ rowCount: 1, rows: [insert] });
    }
    app.decorate("pg", { query } as any);
    await app.register(arenasController);
    await app.ready();
    const inserted = () => query.mock.calls.filter(([sql]) => String(sql).includes("INSERT INTO arena")).length;
    return { app, inserted };
  }

  it("retorna a arena cadastrada com o código gerado", async () => {
    const { app, inserted } = await criarApp(created);
    try {
      const response = await app.inject({ method: "POST", url: "/arenas", payload: body });
      expect(response.statusCode).toBe(201);
      expect(response.json().data.codigo).toBe("ARENA-7K3P");
      expect(inserted()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("tenta de novo quando o código gerado já existe", async () => {
    const { app, inserted } = await criarApp(codeCollision, codeCollision, created);
    try {
      const response = await app.inject({ method: "POST", url: "/arenas", payload: body });
      expect(response.statusCode).toBe(201);
      expect(inserted()).toBe(3);
    } finally {
      await app.close();
    }
  });

  it("retorna 409 após esgotar as tentativas de gerar um código único", async () => {
    const { app, inserted } = await criarApp(...Array(5).fill(codeCollision));
    try {
      const response = await app.inject({ method: "POST", url: "/arenas", payload: body });
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe("CONFLICT");
      expect(inserted()).toBe(5);
    } finally {
      await app.close();
    }
  });

  it("não repete o INSERT em conflitos de outras constraints", async () => {
    const other = Object.assign(new Error("duplicate key"), { code: "23505", constraint: "outra_constraint" });
    const { app, inserted } = await criarApp(other);
    try {
      const response = await app.inject({ method: "POST", url: "/arenas", payload: body });
      expect(response.statusCode).toBe(409);
      expect(inserted()).toBe(1);
    } finally {
      await app.close();
    }
  });
});
