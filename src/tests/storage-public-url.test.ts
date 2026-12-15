import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import { storage } from "../services/storage.js";

const credentials = { S3_ENDPOINT: "http://minio:9000/", S3_PRIVATE_BUCKET: "repeteco-dev", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" };
const saved = { ...process.env };
const spySend = (result: object = {}) => vi.spyOn(S3Client.prototype, "send").mockResolvedValue(result as never);
const buckets = (send: ReturnType<typeof spySend>) => send.mock.calls.map(([command]) => (command.input as { Bucket: string }).Bucket);

describe("bucket público de imagens (S3_PUBLIC_BUCKET e S3_PUBLIC_URL)", () => {
  beforeEach(() => {
    for (const key of ["S3_ENDPOINT", "S3_PRIVATE_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_PUBLIC_URL", "S3_PUBLIC_BUCKET", "S3_BACKUP_BUCKET"]) delete process.env[key];
    Object.assign(process.env, credentials, { S3_PUBLIC_BUCKET: "repeteco-public", S3_PUBLIC_URL: "https://cdn.exemplo" });
  });
  afterEach(() => { vi.restoreAllMocks(); process.env = { ...saved }; });

  it("imagesConfigured exige base pública e um bucket público diferente do privado", () => {
    expect(storage.imagesConfigured()).toBe(true);
    process.env.S3_PUBLIC_URL = "   ";
    expect(storage.imagesConfigured()).toBe(false);
    process.env.S3_PUBLIC_URL = "https://cdn.exemplo";
    delete process.env.S3_PUBLIC_BUCKET;
    expect(storage.imagesConfigured()).toBe(false);
    process.env.S3_PUBLIC_BUCKET = "repeteco-dev";
    expect(storage.imagesConfigured()).toBe(false);
    expect(storage.isConfigured()).toBe(true);
  });

  it("putImage grava no bucket público e devolve S3_PUBLIC_URL (sem barra final) + chave", async () => {
    const send = spySend();
    process.env.S3_PUBLIC_URL = "http://localhost:9000/repeteco-public//";
    const url = await storage.putImage("images/sponsors/a.webp", Buffer.from("x"), "image/webp");
    expect(url).toBe("http://localhost:9000/repeteco-public/images/sponsors/a.webp");
    expect(buckets(send)).toEqual(["repeteco-public"]);
  });

  it("avatar não vai para o bucket de backup", async () => {
    const send = spySend();
    process.env.S3_BACKUP_BUCKET = "repeteco-backup";
    await storage.putImage("images/avatars/u/a.webp", Buffer.from("x"), "image/webp");
    await storage.putImage("images/courts/a.webp", Buffer.from("x"), "image/webp");
    expect(buckets(send)).toEqual(["repeteco-public", "repeteco-public", "repeteco-backup"]);
  });

  it("putFrame grava no bucket privado e devolve URL assinada", async () => {
    const send = spySend();
    const url = await storage.putFrame("images/frames/a.webp", Buffer.from("x"), "image/webp");
    expect(buckets(send)).toEqual(["repeteco-dev"]);
    expect(url).toContain("X-Amz-Signature");
    expect(url).not.toContain("cdn.exemplo");
  });

  it("remove e list escolhem o bucket pelo prefixo da chave", async () => {
    const send = spySend({ Contents: [{ Key: "images/avatars/u/a.webp" }] });
    await expect(storage.list("images/avatars/u/")).resolves.toEqual(["images/avatars/u/a.webp"]);
    await storage.remove("images/avatars/u/a.webp");
    await storage.remove("images/frames/a.webp");
    await storage.remove("frames/arena/camera.jpg");
    expect(buckets(send)).toEqual(["repeteco-public", "repeteco-public", "repeteco-dev", "repeteco-dev"]);
  });
});
