import type { IpLimiter } from "./limiter";
import { sniffImage } from "./sniff";

export { IpLimiter } from "./limiter";

interface Env {
  UPLOADS: R2Bucket;
  PROCESSED: R2Bucket;
  LIMITER: DurableObjectNamespace<IpLimiter>;
  PUBLIC_BASE_URL: string;
  UPLOADS_PER_DAY: string;
  ACCESS_CODE: string;
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_WRONG_CODES = 10;
const VARIANTS = ["main", "thumb-800", "thumb-400"];
const KEY_PATTERN = /^demo\/[0-9a-f-]{36}\.(jpg|png|webp|heic)$/;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (status: number, error: string) => json({ error }, status);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/upload" && request.method === "POST") return upload(request, env);
    if (url.pathname === "/api/status" && request.method === "GET") return status(url, env);
    return fail(404, "Not found");
  },
} satisfies ExportedHandler<Env>;

async function upload(request: Request, env: Env): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const limiter = env.LIMITER.get(env.LIMITER.idFromName(ip));

  if (await limiter.isBlocked("wrong-code", MAX_WRONG_CODES)) {
    return fail(429, "Too many wrong access codes. Try again in an hour.");
  }
  if (!(await sameText(request.headers.get("X-Access-Code") ?? "", encodeURIComponent(env.ACCESS_CODE ?? "")))) {
    await limiter.consume("wrong-code", MAX_WRONG_CODES, 3600);
    return fail(401, "Wrong access code.");
  }

  const length = Number(request.headers.get("Content-Length"));
  if (!length) return fail(411, "The request has no file.");
  if (length > MAX_UPLOAD_BYTES) return fail(413, "The file is larger than 10 MB.");

  const bytes = await request.arrayBuffer();
  const type = sniffImage(new Uint8Array(bytes, 0, Math.min(16, bytes.byteLength)));
  if (!type) return fail(415, "Only JPG, PNG, WebP and HEIC images are accepted.");

  if (!(await limiter.consume("upload", Number(env.UPLOADS_PER_DAY), 86_400))) {
    return fail(429, `Limit reached: ${env.UPLOADS_PER_DAY} uploads per day.`);
  }

  // This is all the web app does. The R2 event notification starts the processing.
  const key = `demo/${crypto.randomUUID()}.${type.ext}`;
  await env.UPLOADS.put(key, bytes, { httpMetadata: { contentType: type.mime } });
  return json({ key }, 201);
}

async function status(url: URL, env: Env): Promise<Response> {
  const key = url.searchParams.get("key") ?? "";
  if (!KEY_PATTERN.test(key)) return fail(400, "Invalid key.");

  const heads = await Promise.all(VARIANTS.map((name) => env.PROCESSED.head(`${key}/${name}.webp`)));
  if (heads.every((head) => head !== null)) {
    const source = heads[0]!.customMetadata ?? {};
    return json({
      state: "done",
      source: {
        width: Number(source.sourceWidth),
        height: Number(source.sourceHeight),
        bytes: Number(source.sourceBytes),
        format: source.sourceFormat,
      },
      files: heads.map((head, i) => ({
        name: VARIANTS[i],
        url: `${env.PUBLIC_BASE_URL}/${head!.key}`,
        width: Number(head!.customMetadata?.width),
        height: Number(head!.customMetadata?.height),
        bytes: head!.size,
      })),
    });
  }

  const failure = await env.PROCESSED.get(`${key}/error.json`);
  if (failure) return json({ state: "failed", ...(await failure.json<{ error: string }>()) });
  return json({ state: "processing" });
}

/** Compares digests in constant time, so neither content nor length leaks. */
async function sameText(a: string, b: string): Promise<boolean> {
  const digest = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  return !!b && crypto.subtle.timingSafeEqual(x, y);
}
