import { z } from 'zod';

const B2_KEYS = [
  'B2_ENDPOINT',
  'B2_REGION',
  'B2_KEY_ID',
  'B2_APPLICATION_KEY',
  'B2_BUCKET',
] as const;

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    // Neon pooled connection string (runtime queries)
    DATABASE_URL: z.url(),
    // Neon direct connection string (migrations); falls back to DATABASE_URL
    DATABASE_URL_DIRECT: z.url().optional(),

    // Exact origin of the web app, for CORS with credentials. Normalised to scheme://host[:port]
    // so a trailing slash or path in the dashboard value can't break the Origin check.
    WEB_ORIGIN: z.url().transform((v) => new URL(v).origin),
    // Other web addresses also allowed to call the API, comma-separated: an old address kept
    // working while the app moves to a new one (D34). Links in set-password emails always use
    // WEB_ORIGIN.
    WEB_ORIGINS_EXTRA: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url().transform((v) => new URL(v).origin))),

    // Proxies between the client and this process, counted from the socket. Measured on Render
    // (2026-10-06): Render's router, its internal hop and Cloudflare's edge = 3. request.ip is
    // the address that many hops back in X-Forwarded-For; anything a client prepends is ignored.
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(3),

    // Shared with the web app's /api Pages Function (D46). A request carrying it may name the
    // visitor's address in x-docflow-client-ip; without it the proxy's own address keys limits.
    PROXY_SHARED_SECRET: z.string().min(32).optional(),

    // None until a real domain exists (plan.md §2.3), then lax
    SESSION_COOKIE_SAMESITE: z.enum(['none', 'lax', 'strict']).default('none'),
    SESSION_TTL_HOURS: z.coerce
      .number()
      .positive()
      .max(24 * 30)
      .default(12),

    // Set by Render on every deploy; reported by /healthz so a deploy can be verified
    RENDER_GIT_COMMIT: z.string().optional(),

    // b2 everywhere real; local (files on disk, served by the API) only for development and
    // CI end-to-end tests, and refused in production
    STORAGE_DRIVER: z.enum(['b2', 'local']).default('b2'),
    LOCAL_STORAGE_DIR: z.string().optional(),
    // Where browsers reach this API, for local-storage URLs (default http://localhost:PORT)
    API_PUBLIC_URL: z.url().optional(),

    // Backblaze B2 (S3-compatible). Required in production; tests inject in-memory storage.
    B2_ENDPOINT: z.url().optional(),
    B2_REGION: z.string().optional(),
    B2_KEY_ID: z.string().optional(),
    B2_APPLICATION_KEY: z.string().optional(),
    B2_BUCKET: z.string().optional(),

    // Shared with the cron worker's TICK_SECRET
    TICK_SHARED_SECRET: z.string().min(32, 'TICK_SHARED_SECRET must be at least 32 characters'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    if (env.STORAGE_DRIVER === 'local') {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_DRIVER'],
        message: 'local storage is for development and CI only',
      });
    }
    for (const key of B2_KEYS) {
      if (!env[key])
        ctx.addIssue({ code: 'custom', path: [key], message: 'Required in production' });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

/** Parse and validate environment variables. Throws (listing every problem) if invalid. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // A blank line like `DATABASE_URL_DIRECT=` in .env means "not set", not an empty value
  const defined = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const result = EnvSchema.safeParse(defined);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
