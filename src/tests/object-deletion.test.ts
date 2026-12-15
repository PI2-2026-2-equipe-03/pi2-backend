import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteQueuedObjects } from "../services/object-deletion.js";
import { storage } from "../services/storage.js";

// pg falso: entrega um job e depois a fila vazia
function fakePool(key: string) {
  let pending = true;
  const query = vi.fn(async (sql: string) => {
    if (!sql.startsWith("SELECT * FROM object_deletion_job")) return { rows: [] };
    const rows = pending ? [{ chave_objeto: key }] : [];
    pending = false;
    return { rows };
  });
  return { connect: async () => ({ query, release: () => {} }) } as never;
}

describe("deleteQueuedObjects", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("apaga só a chave quando o job é de um objeto", async () => {
    vi.spyOn(storage, "isConfigured").mockReturnValue(true);
    const list = vi.spyOn(storage, "list");
    const remove = vi.spyOn(storage, "remove").mockResolvedValue();
    await expect(deleteQueuedObjects(fakePool("images/frames/a.webp"))).resolves.toMatchObject({ completed: 1 });
    expect(remove.mock.calls).toEqual([["images/frames/a.webp"]]);
    expect(list).not.toHaveBeenCalled();
  });

  it("apaga todos os objetos quando o job é um prefixo (avatares)", async () => {
    vi.spyOn(storage, "isConfigured").mockReturnValue(true);
    vi.spyOn(storage, "list").mockResolvedValue(["images/avatars/u/a.webp", "images/avatars/u/b.webp"]);
    const remove = vi.spyOn(storage, "remove").mockResolvedValue();
    await expect(deleteQueuedObjects(fakePool("images/avatars/u/"))).resolves.toMatchObject({ completed: 1 });
    expect(remove.mock.calls).toEqual([["images/avatars/u/a.webp"], ["images/avatars/u/b.webp"]]);
  });
});
