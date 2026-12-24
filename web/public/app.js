const MAX_BYTES = 10 * 1024 * 1024;
const POLL_MS = 1000;
const TIMEOUT_MS = 90_000;
const LABELS = { main: "Main image", "thumb-800": "Thumbnail 800", "thumb-400": "Thumbnail 400" };

const $ = (id) => document.getElementById(id);
const kb = (bytes) => `${(bytes / 1024).toLocaleString("en", { maximumFractionDigits: 1 })} KB`;
const size = (f) => `${f.width} × ${f.height}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let previewUrl;

function say(text, bad = false) {
  $("message").hidden = false;
  $("message").textContent = text;
  $("message").classList.toggle("bad", bad);
}

function showFile() {
  const file = $("file").files[0];
  $("file-name").textContent = file ? file.name : "Choose an image or drop it here";
  $("file-info").textContent = file ? kb(file.size) : "JPG, PNG, WebP or HEIC, up to 10 MB";
}

$("file").addEventListener("change", showFile);
for (const type of ["dragover", "dragleave", "drop"]) {
  $("drop").addEventListener(type, (event) => {
    event.preventDefault();
    $("drop").classList.toggle("over", type === "dragover");
    if (type === "drop" && event.dataTransfer.files.length) {
      $("file").files = event.dataTransfer.files;
      showFile();
    }
  });
}

$("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = $("file").files[0];
  if (file.size > MAX_BYTES) return say("The file is larger than 10 MB.", true);

  $("submit").disabled = true;
  $("results").hidden = true;
  try {
    say("Uploading to the private bucket…");
    const { key } = await call("/api/upload", {
      method: "POST",
      headers: { "X-Access-Code": encodeURIComponent($("code").value.trim()) },
      body: file,
    });
    const { result, seconds } = await waitForResult(key);
    say(`Done in ${seconds} s, from upload event to published files.`);
    show(file, result);
  } catch (error) {
    say(error.message, true);
  } finally {
    $("submit").disabled = false;
  }
});

async function call(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error("Could not reach the server. Check your connection and try again.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `The server answered with an error (${response.status}).`);
  return body;
}

async function waitForResult(key) {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  while (performance.now() - started < TIMEOUT_MS) {
    const result = await call(`/api/status?key=${encodeURIComponent(key)}`);
    if (result.state === "done") return { result, seconds: elapsed() };
    if (result.state === "failed") throw new Error(`Processing failed: ${result.error}.`);
    say(`Uploaded. Waiting for the queue and the processing Worker… ${elapsed()} s`);
    await sleep(POLL_MS);
  }
  throw new Error("This is taking longer than expected. Please try again in a minute.");
}

function picture(src, alt, onerror) {
  const img = new Image();
  img.alt = alt;
  img.onerror = onerror;
  img.src = src;
  return img;
}

function show(file, { source, files }) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(file);
  const main = files[0];

  $("source-info").textContent = `${size(source)}, ${kb(source.bytes)}`;
  $("source-frame").replaceChildren(
    picture(previewUrl, "Original image", () => {
      $("source-frame").textContent = "This browser can't display the original format (HEIC). The processed files work everywhere.";
    }),
  );
  $("main-info").textContent = `${size(main)}, ${kb(main.bytes)}`;
  $("main-frame").replaceChildren(picture(main.url, "Processed image", null));

  $("rows").replaceChildren(
    ...files.map((f) => {
      const row = document.createElement("tr");
      const change = Math.round((f.bytes / source.bytes - 1) * 100);
      for (const text of [LABELS[f.name], size(f), kb(f.bytes), `${change > 0 ? "+" : ""}${change}%`]) {
        row.insertCell().textContent = text;
      }
      const link = document.createElement("a");
      Object.assign(link, { href: f.url, target: "_blank", rel: "noopener", textContent: "Open WebP" });
      row.insertCell().append(link);
      return row;
    }),
  );
  $("results").hidden = false;
}
