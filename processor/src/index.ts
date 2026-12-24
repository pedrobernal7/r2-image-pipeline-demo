import { errorKey, outputKey, planVariants, retryDelay } from "./plan";

interface Env {
  UPLOADS: R2Bucket;
  PROCESSED: R2Bucket;
  IMAGES: ImagesBinding;
  DLQ: Queue<Job>;
  RETENTION_HOURS: string;
}

/** Body of an R2 event notification. `reason` is only added by us, on the way to the DLQ. */
interface Job {
  action: string;
  bucket: string;
  object: { key: string; size?: number; eTag?: string };
  eventTime: string;
  reason?: string;
}

/** The file itself is the problem, so retrying cannot help. */
class PermanentError extends Error {}

const DLQ_NAME = "image-jobs-dlq";
const MAX_INPUT_BYTES = 20 * 1024 * 1024; // Images binding input limit

/** Not an image (9412), or an image too damaged to decode (9516). Other codes are retried. */
const isBadFile = (error: Partial<ImagesError>) =>
  error?.code === 9412 || (error?.code === 9516 && /decoding/i.test(error.message ?? ""));

export default {
  async queue(batch, env) {
    // One at a time: each source image is held in memory (128 MB per isolate).
    for (const message of batch.messages) {
      if (batch.queue === DLQ_NAME) await recordFailure(message, env);
      else await handleJob(message, env);
    }
  },

  async scheduled(_controller, env) {
    const hours = Number(env.RETENTION_HOURS);
    if (!(hours > 0)) return;
    const cutoff = Date.now() - hours * 3_600_000;
    await Promise.all([sweep(env.UPLOADS, cutoff), sweep(env.PROCESSED, cutoff)]);
  },
} satisfies ExportedHandler<Env, Job>;

async function handleJob(message: Message<Job>, env: Env): Promise<void> {
  const { key } = message.body.object;
  try {
    await processImage(key, env);
    message.ack();
  } catch (error) {
    const badFile = isBadFile(error as Partial<ImagesError>);
    const reason = badFile
      ? "The file is damaged or is not a supported image"
      : error instanceof Error ? error.message : String(error);
    const code = (error as Partial<ImagesError>)?.code;
    console.error({ event: "job_failed", key, attempt: message.attempts, code, reason });
    if (badFile || error instanceof PermanentError) {
      await env.DLQ.send({ ...message.body, reason });
      message.ack();
    } else {
      // After max_retries the queue moves the message to the DLQ by itself.
      message.retry({ delaySeconds: retryDelay(message.attempts) });
    }
  }
}

async function processImage(key: string, env: Env): Promise<void> {
  const started = Date.now();
  const object = await env.UPLOADS.get(key);
  if (!object) {
    console.warn({ event: "source_missing", key });
    return;
  }
  if (object.size > MAX_INPUT_BYTES) {
    await object.body.cancel();
    throw new PermanentError("Image is larger than 20 MB");
  }

  const source = await object.blob();
  const info = await env.IMAGES.info(source.stream());
  if (!("width" in info)) throw new PermanentError("SVG files are not supported");
  const variants = planVariants(info.width, info.height);

  // Render everything before writing, so a failed job never leaves a partial set.
  const rendered = await Promise.all(
    variants.map(async (variant) => {
      const result = await env.IMAGES.input(source.stream())
        .transform({ width: variant.width, height: variant.height, fit: "cover" })
        .output({ format: "image/webp", quality: 82 });
      return { variant, bytes: await new Response(result.image()).arrayBuffer() };
    }),
  );

  await Promise.all(
    rendered.map(({ variant, bytes }) =>
      env.PROCESSED.put(outputKey(key, variant.name), bytes, {
        httpMetadata: { contentType: "image/webp", cacheControl: "public, max-age=3600" },
        customMetadata: {
          width: String(variant.width),
          height: String(variant.height),
          sourceWidth: String(info.width),
          sourceHeight: String(info.height),
          sourceFormat: info.format,
          sourceBytes: String(object.size),
        },
      }),
    ),
  );
  console.log({ event: "job_done", key, ms: Date.now() - started });
}

/** Publishes a small marker so clients can tell "failed" from "still processing". */
async function recordFailure(message: Message<Job>, env: Env): Promise<void> {
  const { object, reason } = message.body;
  try {
    const error = reason ?? "Processing failed after several retries";
    console.error({ event: "dead_letter", key: object.key, error });
    await env.PROCESSED.put(errorKey(object.key), JSON.stringify({ error }), {
      httpMetadata: { contentType: "application/json" },
    });
    message.ack();
  } catch {
    message.retry({ delaySeconds: retryDelay(message.attempts) });
  }
}

async function sweep(bucket: R2Bucket, cutoff: number): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ cursor });
    const expired = page.objects.filter((o) => o.uploaded.getTime() < cutoff).map((o) => o.key);
    if (expired.length) await bucket.delete(expired);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
