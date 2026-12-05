/** Public read-only smoke: never starts setup or a billable conversation. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const base = new URL(process.argv[2] ?? "http://127.0.0.1:8080");
if (
  base.protocol !== "https:" &&
  !(
    base.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(base.hostname)
  )
)
  throw new Error("https_required");
for (const path of ["/health", "/ready", "/"]) {
  const response = await fetch(new URL(path, base), {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("endpoint_failed");
  if (path === "/") {
    const html = await response.text();
    if (
      !html.includes("Tavus PAL on FaceTime") ||
      !html.includes("summary_large_image")
    )
      throw new Error("metadata_missing");
  }
}
for (const file of ["nomi-preview.png", "chert-logo.png"]) {
  const expected = readFileSync(`assets/${file}`);
  const hash = (v: Uint8Array) => createHash("sha256").update(v).digest("hex");
  const response = await fetch(
    new URL(`/assets/${file}?v=${hash(expected).slice(0, 16)}`, base),
    { redirect: "error" },
  );
  if (
    !response.ok ||
    hash(new Uint8Array(await response.arrayBuffer())) !== hash(expected)
  )
    throw new Error("asset_mismatch");
}
console.log(
  "Read-only service, metadata and original-asset smoke passed. No call created.",
);
