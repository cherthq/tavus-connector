import { z } from "zod";
const secureOrigin = z
  .string()
  .url()
  .refine((v) => {
    const u = new URL(v);
    return (
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(u.hostname)))
    );
  });
const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  PUBLIC_ORIGIN: secureOrigin,
  CHERT_ORIGIN: secureOrigin,
  CHERT_RELAY_ORIGIN: secureOrigin,
  CHERT_TAVUS_CLIENT_SECRET: z.string().min(32),
  DATABASE_URL: z.string().min(1),
  SEAL_KEY: z.string().refine((s) => Buffer.from(s, "base64").length === 32),
  LIVEKIT_URL: z
    .string()
    .url()
    .refine((v) => new URL(v).protocol === "wss:"),
  LIVEKIT_API_KEY: z.string().min(1),
  LIVEKIT_API_SECRET: z.string().min(1),
  CALLS_ENABLED: z.enum(["true", "false"]).default("false"),
  MAX_CALL_SECONDS: z.coerce.number().int().min(30).max(1800).default(300),
  MEDIA_PYTHON: z.string().default(".venv/bin/python"),
  MEDIA_SCRIPT: z.string().default("media-worker/bridge.py"),
  PILOT_PROJECT_IDS: z.string().default(""),
});
export type Config = z.infer<typeof schema>;
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success)
    throw new Error(
      "invalid_configuration:" +
        result.error.issues.map((i) => i.path.join(".")).join(","),
    );
  return result.data;
}
