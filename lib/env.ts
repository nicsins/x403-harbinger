type Env = Record<string, string | undefined>;

/** Production semantics: Vercel production, or NODE_ENV=production when VERCEL_ENV is unset (e.g. non-Vercel deploy). */
export function isProductionEnv(env: Env = process.env): boolean {
  const vercel = env.VERCEL_ENV;
  if (vercel === "production") return true;
  if (!vercel && env.NODE_ENV === "production") return true;
  return false;
}