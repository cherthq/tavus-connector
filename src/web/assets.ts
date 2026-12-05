import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const asset = (filename: string) => {
  const bytes = readFileSync(`assets/${filename}`);
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return {
    bytes,
    src: `/assets/${filename}?v=${digest}`,
    contentType: "image/png",
  };
};
export const LOGO = asset("chert-logo.png");
export const PREVIEW = asset("nomi-preview.png");
export const ASSETS = new Map([
  ["/assets/chert-logo.png", LOGO],
  ["/assets/nomi-preview.png", PREVIEW],
]);
