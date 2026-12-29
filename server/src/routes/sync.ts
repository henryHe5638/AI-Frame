import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import path from "node:path";
import { db, DATA_DIR } from "../db.js";
import { getSettings } from "../config.js";
import { syncAssets, syncSingleAsset, fetchAssetImage, fetchAssetOriginal, refreshDuplicatesSafe, ImmichError } from "../immich.js";
import { enqueueNewPhotos, applyGroupDedupNow } from "../queue.js";
import { localDedupAfterSync } from "../localDedup.js";
import { verifyPublicImageUrl } from "../publicImage.js";

/**
 * 内存 LRU（Map 按插入序即最旧在前）。上限按字节算：
 * Immich 并发读缩略图受机械盘随机 IO 限制（实测 12 并发每张 ~2.4s），
 * 缓存命中是唯一稳定快的路径；NAS 内存充足，给 512MB。
 */
const imageCache = new Map<string, { buffer: Buffer; contentType: string }>();
let imageCacheBytes = 0;
const IMAGE_CACHE_MAX_BYTES = 512 * 1024 * 1024;

function cacheGet(key: string): { buffer: Buffer; contentType: string } | undefined {
  const v = imageCache.get(key);
  if (v) {
    imageCache.delete(key);
    imageCache.set(key, v); // 移到末尾（最近使用）
  }
  return v;
}

function cacheSet(key: string, value: { buffer: Buffer; contentType: string }): void {
  const size = value.buffer.length;
  if (size > IMAGE_CACHE_MAX_BYTES) return; // 单条超限不缓存
  while (imageCacheBytes + size > IMAGE_CACHE_MAX_BYTES && imageCache.size > 0) {
    const oldest = imageCache.keys().next().value;
    if (oldest === undefined) break;
    imageCacheBytes -= imageCache.get(oldest)!.buffer.length;
    imageCache.delete(oldest);
  }
  imageCache.set(key, value);
  imageCacheBytes += size;
}

/* ---------------- 缩略图磁盘缓存 + 回源并发控制 ----------------
 * 瓶颈在 Immich 从机械盘随机读：并发越高单张越慢（实测 12 并发每张 ~2.4s），
 * 且缩略图内容不可变。策略：内存 → 磁盘 → Immich（限 4 并发回源，同图请求合并），
 * 每张图一生只回源一次，之后内存/磁盘命中都是毫秒级。
 */
const THUMB_CACHE_DIR = path.join(DATA_DIR, "thumb-cache");
const EXT_BY_MIME: Record<string, string> = {
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/png": "png",
};
const THUMB_EXTS = ["webp", "jpg", "png"];

function thumbCacheFile(key: string, ext: string): string {
  // key 是 uuid:size 形态，直接作文件名安全；统一替换非安全字符兜底
  return path.join(THUMB_CACHE_DIR, `${key.replace(/[^\w-]/g, "_")}.${ext}`);
}

async function diskCacheGet(key: string): Promise<{ buffer: Buffer; contentType: string } | undefined> {
  for (const ext of THUMB_EXTS) {
    try {
      const buffer = await fs.promises.readFile(thumbCacheFile(key, ext));
      return { buffer, contentType: `image/${ext === "jpg" ? "jpeg" : ext}` };
    } catch {
      /* 不存在则尝试下一种扩展名 */
    }
  }
  return undefined;
}

async function diskCacheSet(key: string, value: { buffer: Buffer; contentType: string }): Promise<void> {
  const ext = EXT_BY_MIME[value.contentType];
  if (!ext) return;
  try {
    await fs.promises.mkdir(THUMB_CACHE_DIR, { recursive: true });
    await fs.promises.writeFile(thumbCacheFile(key, ext), value.buffer);
  } catch {
    /* 磁盘缓存尽力而为，失败不影响响应 */
  }
}

/** Immich 回源并发上限：磁盘随机读是瓶颈，排队比一拥而上总耗时更短、单张更可预期 */
const IMMICH_FETCH_CONCURRENCY = 4;
let immichInflight = 0;
const immichWaiters: Array<() => void> = [];

async function withImmichSlot<T>(fn: () => Promise<T>): Promise<T> {
  while (immichInflight >= IMMICH_FETCH_CONCURRENCY) {
    await new Promise<void>((resolve) => immichWaiters.push(resolve));
  }
  immichInflight++;
  try {
    return await fn();
  } finally {
    immichInflight--;
    immichWaiters.shift()?.();
  }
}

/** 同一 key 只回源一次：并发请求合并到同一个 Promise */
const imageInflight = new Map<string, Promise<{ buffer: Buffer; contentType: string }>>();

function loadImage(
  settings: Parameters<typeof fetchAssetImage>[0],
  key: string,
  assetId: string,
  size: "preview" | "thumbnail"
): Promise<{ buffer: Buffer; contentType: string }> {
  let p = imageInflight.get(key);
  if (!p) {
    p = (async () => {
      const disk = await diskCacheGet(key);
      if (disk) return disk;
      const img = await withImmichSlot(() => fetchAssetImage(settings, assetId, size));
      void diskCacheSet(key, img);
      return img;
    })();
    imageInflight.set(key, p);
    p.then(
      () => imageInflight.delete(key),
      () => imageInflight.delete(key)
    );
  }
  return p;
}

/** 从 webhook body 中宽容地提取 asset id */
function extractWebhookAssetIds(body: unknown): string[] {
  const ids = new Set<string>();
  const visit = (v: unknown, depth: number): void => {
    if (depth > 6 || v == null) return;
    if (typeof v === "string") {
      // UUID 形态
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) ids.add(v);
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) visit(item, depth + 1);
      return;
    }
    if (typeof v === "object") {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (/^(id|assetId|asset_id|assetIds)$/i.test(k) && typeof val === "string") {
          ids.add(val);
        } else {
          visit(val, depth + 1);
        }
      }
    }
  };
  visit(body, 0);
  return [...ids];
}

export default async function syncRoutes(app: FastifyInstance): Promise<void> {
  /** 触发全量同步（Immich 不可达时返回友好错误，不 crash） */
  app.post("/api/sync", async (_req, reply) => {
    const settings = getSettings();
    try {
      const result = await syncAssets(settings);
      enqueueNewPhotos(result.addedIds);
      await refreshDuplicatesSafe(settings);
      const dedup = applyGroupDedupNow();
      // 兜底：为仍无 dhash 的照片排入相似分析队列
      localDedupAfterSync();
      return reply.send({ ok: true, ...result, queued: result.addedIds.length, dedupMarked: dedup.marked });
    } catch (e) {
      if (e instanceof ImmichError) {
        return reply.code(502).send({ ok: false, error: e.message });
      }
      throw e;
    }
  });

  /** Immich v3 Workflow webhook：解析出 asset id 即触发该资产同步 + 入队 */
  app.post("/api/immich-webhook", async (req, reply) => {
    const settings = getSettings();
    if (!settings.webhookEnabled) {
      return reply.send({ ok: true, skipped: true, reason: "webhook disabled" });
    }
    const ids = extractWebhookAssetIds(req.body);
    if (ids.length === 0) {
      return reply.send({ ok: true, synced: 0, queued: 0 });
    }
    let synced = 0;
    const queued: string[] = [];
    const errors: string[] = [];
    for (const id of ids.slice(0, 50)) {
      try {
        const isNew = await syncSingleAsset(settings, id);
        synced++;
        if (isNew) queued.push(id);
      } catch (e) {
        errors.push(`${id}: ${(e as Error).message}`);
      }
    }
    enqueueNewPhotos(queued);
    return reply.send({ ok: errors.length === 0, synced, queued: queued.length, errors });
  });

  /**
   * 公网临时签名图片（供只接受 HTTP(S) 图片地址的图像提供方拉图，如阿里云 MaaS 网关）。
   * 无需登录，但必须带有效签名与有效期（见 publicImage.ts），只提供 preview 图。
   */
  app.get<{
    Params: { id: string };
    Querystring: { exp?: string; sig?: string };
  }>("/api/public/image/:id", async (req, reply) => {
    const id = Number(req.params.id);
    const exp = Number(req.query.exp);
    const sig = String(req.query.sig ?? "");
    if (!verifyPublicImageUrl(id, exp, sig)) {
      return reply.code(403).send({ error: "签名无效或已过期" });
    }
    const photo = db
      .prepare("SELECT immichId FROM photos WHERE id = ?")
      .get(id) as { immichId: string } | undefined;
    if (!photo) return reply.code(404).send({ error: "photo not found" });
    try {
      const img = await fetchAssetImage(getSettings(), photo.immichId, "preview");
      return reply.type(img.contentType).send(img.buffer);
    } catch (e) {
      if (e instanceof ImmichError) {
        return reply.code(502).send({ error: e.message });
      }
      throw e;
    }
  });

  /**
   * 图片代理：服务端带 x-api-key 从 Immich 拉流返回，带内存缓存。
   * variant：默认（未传）漫画化完成后返回漫画图，否则原图；
   *   original = 强制 Immich 原图；cartoon = 强制漫画图（未漫画化 404）。
   * download=1：按附件下发。variant=original 时拉 Immich 原始文件（不缓存）；
   *   variant=cartoon 时下发本地漫画 JPEG。文件名取原文件名（去扩展名）。
   */
  app.get<{
    Params: { id: string };
    Querystring: { size?: string; variant?: string; download?: string };
  }>("/api/assets/:id/image", async (req, reply) => {
    const photo = db
      .prepare("SELECT immichId, fileName, cartoonImage FROM photos WHERE id = ?")
      .get(Number(req.params.id)) as
      | { immichId: string; fileName: string | null; cartoonImage: string | null }
      | undefined;
    if (!photo) return reply.code(404).send({ error: "photo not found" });

    const variant = req.query.variant === "original" || req.query.variant === "cartoon"
      ? req.query.variant
      : "default";
    const download = req.query.download === "1";
    // 附件文件名：保留原名（原始文件保留扩展名，漫画图改 .jpg）；非 ASCII 名走 RFC 5987
    const baseName = (photo.fileName ?? `photo-${req.params.id}`).replace(/\.[^.]+$/, "");
    const origExt = (photo.fileName?.match(/\.[^.]+$/)?.[0] ?? ".jpg").toLowerCase();
    const attach = (name: string): string =>
      `attachment; filename="photo-${req.params.id}.jpg"; filename*=UTF-8''${encodeURIComponent(name)}`;

    if (variant === "cartoon" || (variant === "default" && photo.cartoonImage)) {
      if (!photo.cartoonImage) return reply.code(404).send({ error: "未漫画化" });
      const file = path.join(DATA_DIR, "cartoon", path.basename(photo.cartoonImage));
      try {
        const buffer = fs.readFileSync(file);
        if (download) reply.header("Content-Disposition", attach(`${baseName}-cartoon.jpg`));
        return reply.header("Cache-Control", "private, max-age=31536000, immutable").type("image/jpeg").send(buffer);
      } catch {
        if (variant === "cartoon") return reply.code(404).send({ error: "漫画图文件丢失" });
        // 默认模式：文件丢失则回退原图
      }
    }

    // 下载原图：拉 Immich 原始文件（含 HEIC 等原始格式），不经缓存
    if (download && variant === "original") {
      try {
        const img = await fetchAssetOriginal(getSettings(), photo.immichId);
        reply.header("Content-Disposition", attach(`${baseName}${origExt}`));
        return reply.type(img.contentType).send(img.buffer);
      } catch (e) {
        if (e instanceof ImmichError) {
          return reply.code(502).send({ error: e.message });
        }
        throw e;
      }
    }

    const size = req.query.size === "thumbnail" ? "thumbnail" : "preview";
    const cacheKey = `${photo.immichId}:${size}`;
    // 前端 URL 带内容版本号 v（漫画图随 cartoonedAt 变），可安全长缓存；
    // ETag 作为 revalidate 兜底（无 v 的旧链接仍正确）
    const etag = `"${photo.immichId}-${size}${photo.cartoonImage ? "-c" : ""}"`;
    reply.header("ETag", etag).header("Cache-Control", "private, max-age=31536000, immutable");
    if (req.headers["if-none-match"] === etag) return reply.code(304).send();
    const cached = cacheGet(cacheKey);
    if (cached) {
      return reply.type(cached.contentType).send(cached.buffer);
    }
    try {
      const img = await loadImage(getSettings(), cacheKey, photo.immichId, size);
      cacheSet(cacheKey, img);
      return reply.type(img.contentType).send(img.buffer);
    } catch (e) {
      if (e instanceof ImmichError) {
        return reply.code(502).send({ error: e.message });
      }
      throw e;
    }
  });
}
