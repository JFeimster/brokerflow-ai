// Phase 01 is intentionally incapable of selecting a live Plaid endpoint.
export function sandboxConfig(env = process.env) {
  if (env.DISTILLED_CONNECT_ENABLED !== 'true' || env.PLAID_ENV !== 'sandbox' ||
      env.DISTILLED_CONNECT_SYNTHETIC_ONLY !== 'true' || env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production') {
    throw new Error('Distilled Connect Sandbox is disabled');
  }
  if (!env.PLAID_CLIENT_ID || !env.PLAID_SECRET) throw new Error('Sandbox credentials unavailable');
  return { clientId: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET };
}
