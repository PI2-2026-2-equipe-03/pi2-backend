import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { managedFrameKey } from "../services/object-deletion.js";

const saved = { ...process.env };

describe("managedFrameKey (prefixo images/frames/)", () => {
  beforeEach(() => { delete process.env.S3_PUBLIC_URL; });
  afterEach(() => { process.env = { ...saved }; });

  it("devolve a chave quando a URL vem do prefixo público de frames", () => {
    process.env.S3_PUBLIC_URL = "https://cdn.exemplo";
    expect(managedFrameKey("https://cdn.exemplo/images/frames/abc-123.webp")).toBe("images/frames/abc-123.webp");
    // Barra final da base é normalizada em publicBaseUrl.
    process.env.S3_PUBLIC_URL = "https://cdn.exemplo/";
    expect(managedFrameKey("https://cdn.exemplo/images/frames/x.webp")).toBe("images/frames/x.webp");
  });

  it("devolve null para foto de quadra, prefixo parecido, host diferente e URL sem base", () => {
    process.env.S3_PUBLIC_URL = "https://cdn.exemplo";
    expect(managedFrameKey("https://cdn.exemplo/images/courts/abc-123.webp")).toBeNull();
    expect(managedFrameKey("https://cdn.exemplo/images/frames-antigo/x.webp")).toBeNull();
    expect(managedFrameKey("https://outro.exemplo/images/frames/abc-123.webp")).toBeNull();
    expect(managedFrameKey("images/frames/abc-123.webp")).toBeNull();
    expect(managedFrameKey("https://cdn.exemplo/images/frames/")).toBeNull();
  });

  it("devolve null para subpasta, '..', query e fragmento depois do prefixo", () => {
    process.env.S3_PUBLIC_URL = "https://cdn.exemplo";
    expect(managedFrameKey("https://cdn.exemplo/images/frames/../courts/x.webp")).toBeNull();
    expect(managedFrameKey("https://cdn.exemplo/images/frames/sub/x.webp")).toBeNull();
    expect(managedFrameKey("https://cdn.exemplo/images/frames/x.webp?v=2")).toBeNull();
    expect(managedFrameKey("https://cdn.exemplo/images/frames/x.webp#a")).toBeNull();
  });

  it("devolve null sem URL, com null e sem S3_PUBLIC_URL (dev sem storage)", () => {
    process.env.S3_PUBLIC_URL = "https://cdn.exemplo";
    expect(managedFrameKey(null)).toBeNull();
    expect(managedFrameKey(undefined)).toBeNull();
    delete process.env.S3_PUBLIC_URL;
    expect(managedFrameKey("https://cdn.exemplo/images/frames/abc-123.webp")).toBeNull();
  });
});
