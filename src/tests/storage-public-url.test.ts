import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import { storage } from "../services/storage.js";

const credentials = { S3_ENDPOINT: "http://minio:9000/", S3_BUCKET: "repeteco-dev", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" };
const saved = { ...process.env };

describe("URL pública das imagens (S3_PUBLIC_URL)", () => {
  beforeEach(() => {
    for (const key of ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_PUBLIC_URL", "S3_BACKUP_BUCKET"]) delete process.env[key];
    Object.assign(process.env, credentials);
  });
  afterEach(() => { vi.restoreAllMocks(); process.env = { ...saved }; });

  it("imagesConfigured exige S3_PUBLIC_URL além das credenciais", () => {
    expect(storage.isConfigured()).toBe(true);
    expect(storage.imagesConfigured()).toBe(false);
    process.env.S3_PUBLIC_URL = "   ";
    expect(storage.imagesConfigured()).toBe(false);
    process.env.S3_PUBLIC_URL = "https://cdn.exemplo";
    expect(storage.imagesConfigured()).toBe(true);
  });

  it("putImage devolve S3_PUBLIC_URL (sem barra final) + chave, nunca o S3_ENDPOINT", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({} as never);
    process.env.S3_PUBLIC_URL = "http://localhost:9000/repeteco-dev//";
    const url = await storage.putImage("images/sponsors/a.webp", Buffer.from("x"), "image/webp");
    expect(url).toBe("http://localhost:9000/repeteco-dev/images/sponsors/a.webp");
    expect(url).not.toContain("minio");
    expect(send).toHaveBeenCalledTimes(1);
  });
});
