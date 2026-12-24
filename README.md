# R2 image pipeline demo

Upload an image to a private R2 bucket and three web-ready files appear in a public bucket a few seconds later. The upload itself starts the work, so the app that uploads doesn't call any extra API.

**Live demo:** https://image-demo.lodgelies.com (needs an access code)

For each image, the pipeline creates:

| File | Landscape or square source | Portrait source |
|---|---|---|
| `main.webp` | 1920 × 1080 | 1080 × 1920 |
| `thumb-800.webp` | 800 × 450 | 800 × 1422 |
| `thumb-400.webp` | 400 × 225 | 400 × 711 |

Crops are centered. Phone photos stored sideways are rotated correctly before cropping. Images smaller than the target are enlarged so the output size is always exact.

## How it works

```mermaid
flowchart LR
    app["Web page or .NET app"] -->|PUT image| uploads[("R2: demo-uploads<br/>private")]
    uploads -->|object-create event| queue["Queue: image-jobs"]
    queue --> worker["Processor Worker<br/>+ Images binding"]
    uploads -.->|read original| worker
    worker -->|3 WebP files| processed[("R2: demo-processed<br/>public")]
    worker -->|damaged file, or 3 failed retries| dlq["Queue: image-jobs-dlq"]
    dlq -->|error.json| processed
    processed -->|custom domain| visitors["Browser"]
```

Files are named after the full source key, so results are predictable:

```
demo-uploads/photos/house.jpg
  → demo-processed/photos/house.jpg/main.webp
  → demo-processed/photos/house.jpg/thumb-800.webp
  → demo-processed/photos/house.jpg/thumb-400.webp
```

**When something fails**

- Temporary errors are retried up to 3 times, after 5, 10 and 20 seconds.
- Damaged or unsupported files skip the retries and go straight to the dead letter queue.
- Every message in the dead letter queue is logged and written as `<source key>/error.json`, so clients can tell "failed" from "still processing".
- The three files are written only after all three have been generated. Processing the same image twice overwrites the same files.

## Project layout

| Path | Contents |
|---|---|
| `processor/` | Queue consumer, dead letter handling and hourly cleanup |
| `web/` | Demo page, upload and status API, per-IP limits |
| `test/` | Unit tests for sizes, file naming and file type detection |

The `web/` Worker is only for this demo. A production app needs just `processor/`.

## Connecting an existing .NET app

If the app already uploads to R2, **its code does not change**. Point the notification at the bucket it already uses. `PutObject`, `CopyObject` and completed multipart uploads all trigger the pipeline, whichever SDK sends them.

1. In `processor/wrangler.jsonc`, set `bucket_name` of `UPLOADS` to the app's bucket and `PROCESSED` to a **different** public bucket. Using the same bucket for both would make the pipeline process its own output.
2. In the same file, set `RETENTION_HOURS` to `"0"`, and skip the lifecycle commands below. **Otherwise the demo cleanup deletes the app's originals after 24 hours.**
3. Create the queues and deploy the processor.
4. Create the notification, optionally limited to a folder:

   ```sh
   npx wrangler r2 bucket notification create <APP_BUCKET> --event-type object-create --queue image-jobs --prefix "photos/"
   ```

The app can build the result URL from the key it uploaded:

```csharp
var thumbnailUrl = $"https://<PUBLIC_DOMAIN>/{key}/thumb-400.webp";
```

Processing usually takes a few seconds, so show a placeholder until the file exists. Images uploaded before the notification was created are not processed. Copy them onto themselves or upload them again to trigger it.

## Deploying

You need Node.js 22 or later, a Cloudflare account with R2 enabled, and a domain in that account.

First, replace the `lodgelies.com` addresses with your own in `web/wrangler.jsonc` and `web/public/_headers`. Then:

```sh
npm install
npx wrangler login

# Buckets and queues
npx wrangler r2 bucket create demo-uploads
npx wrangler r2 bucket create demo-processed
npx wrangler queues create image-jobs
npx wrangler queues create image-jobs-dlq

# Upload event -> queue
npx wrangler r2 bucket notification create demo-uploads --event-type object-create --queue image-jobs

# Public domain for the processed files (the zone ID is on the domain's overview page)
npx wrangler r2 bucket domain add demo-processed --domain <PUBLIC_DOMAIN> --zone-id <ZONE_ID> --min-tls 1.2

# Demo only: delete everything after one day
npx wrangler r2 bucket lifecycle add demo-uploads expire-1d --expire-days 1
npx wrangler r2 bucket lifecycle add demo-processed expire-1d --expire-days 1

# Workers
npm run deploy:processor
npm run deploy:web
npx wrangler secret put ACCESS_CODE -c web/wrangler.jsonc
```

To follow the processing live, run `npx wrangler tail image-demo-processor`. To check the code, run `npm run typecheck` and `npm test`.

## Limits

- **Demo uploads:** JPG, PNG, WebP or HEIC up to 10 MB, checked by content rather than file name. Each IP address gets 10 uploads per day.
- **Processor:** accepts originals up to 20 MB, the limit of the Images binding.
- **Deletion after 24 hours:** R2 can take up to another day to remove expired objects, so an hourly job also deletes anything older than 24 hours. The lifecycle rules remain as a safety net. Cached copies can last up to one more hour.
- **Cost:** each image uses 3 Cloudflare Images transformations. The free plan includes 5,000 per month, or about 1,600 images. On the paid plan, extra transformations cost $0.50 per 1,000. See [Images pricing](https://developers.cloudflare.com/images/pricing/).
