import { createServer } from "node:http";
import sharp from "sharp";

const upstream = "http://autumn:14704";
const sizes = new Set([64, 128, 256, 512, 960]);
const cache = new Map();
const pending = new Map();
const budget = 64 * 1024 * 1024;
const ttl = 300_000;
let used = 0;
sharp.cache(false);
sharp.concurrency(1);

function evict(key) {
  used -= cache.get(key).bytes.length;
  cache.delete(key);
}

async function generate(path, width) {
  const response = await fetch(upstream + path, {
    redirect: "manual", signal: AbortSignal.timeout(6000),
  });
  const control = response.headers.get("cache-control") ?? "";
  if (response.status !== 200 || response.headers.get("content-type") !== "image/webp" ||
      !/\bpublic\b/i.test(control) || /private|no-store|no-cache/i.test(control)) {
    await response.body?.cancel();
    return;
  }
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) return;
    parts.push(chunk);
  }
  const input = Buffer.concat(parts);
  const image = sharp(input, { limitInputPixels: 16_000_000 });
  const meta = await image.metadata();
  let bytes = input;
  if (meta.width > width && (meta.pages ?? 1) === 1) {
    const resized = await image.resize({ width, withoutEnlargement: true })
      .webp({ quality: 82, effort: 3 }).toBuffer();
    if (resized.length < input.length) bytes = resized;
  }
  const maxAge = Number(/max-age=(\d+)/i.exec(control)?.[1] ?? 0);
  if (!maxAge) return;
  return { bytes, expires: Date.now() + Math.min(ttl, maxAge * 1000) };
}

async function preview(key, path, width) {
  const hit = cache.get(key);
  if (hit) {
    evict(key);
    if (hit.expires > Date.now()) {
      cache.set(key, hit);
      used += hit.bytes.length;
      return hit;
    }
  }
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 6) return;
  const job = generate(path, width).then(result => {
    if (result) {
      while (used + result.bytes.length > budget || cache.size >= 4096) {
        evict(cache.keys().next().value);
      }
      cache.set(key, result);
      used += result.bytes.length;
    }
    return result;
  }).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

createServer(async (req, res) => {
  const match = /^\/(avatars|icons|banners|attachments)\/([a-zA-Z0-9_-]{20,128})\?width=(\d+)$/.exec(req.url);
  if (!match || req.method !== "GET" || !sizes.has(Number(match[3]))) {
    res.writeHead(404).end();
    return;
  }
  const path = "/" + match[1] + "/" + match[2];
  try {
    const result = await preview(req.url, path, Number(match[3]));
    if (result) {
      res.writeHead(200, {
        "Content-Type": "image/webp",
        "Content-Length": result.bytes.length,
        "Cache-Control": "public, max-age=" + Math.max(0, Math.floor((result.expires - Date.now()) / 1000)),
        "Access-Control-Allow-Origin": "*",
        "X-Content-Type-Options": "nosniff",
      }).end(result.bytes);
      return;
    }
  } catch {
    // Let Autumn serve the unmodified preview on errors or unsupported formats.
  }
  res.writeHead(302, { Location: path, "Cache-Control": "no-store" }).end();
}).listen(8080);
