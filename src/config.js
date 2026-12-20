const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const bool = (v, d) =>
  v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());

/**
 * All settings come from environment variables (see .env.example).
 * Overrides let tests build isolated instances.
 */
function loadConfig(overrides = {}) {
  const e = { ...process.env, ...overrides };
  const port = num(e.PORT, 3000);
  const onVercel = Boolean(e.VERCEL);

  // Vercel tells every deployment its permanent production address; use it until you set BASE_URL yourself.
  const vercelHost = e.VERCEL_PROJECT_PRODUCTION_URL || '';

  return {
    port,
    onVercel,
    // The public address of your short-link domain, e.g. https://go.mybrand.ng
    baseUrl: (e.BASE_URL || (vercelHost ? `https://${vercelHost}` : `http://localhost:${port}`)).replace(/\/+$/, ''),
    // MariaDB / MySQL connection
    db: {
      host: e.DB_HOST || '',
      port: num(e.DB_PORT, 3306),
      name: e.DB_NAME || '',
      user: e.DB_USER || '',
      password: e.DB_PASSWORD || '',
      ssl: String(e.DB_SSL || 'true').toLowerCase(),
      poolSize: num(e.DB_POOL_SIZE, 3),
    },
    brand: e.BRAND_NAME || 'QRLink',

    // Bachs payments. Sandbox keys (sk_sandbox_...) are sent to the sandbox automatically.
    bachs: {
      secretKey: e.BACHS_SECRET_KEY || '',
      webhookSecret: e.BACHS_WEBHOOK_SECRET || '',
      baseUrl: e.BACHS_BASE_URL || (String(e.BACHS_SECRET_KEY || '').startsWith('sk_sandbox_') ? 'https://sandbox-api.bachs.io' : 'https://api.bachs.io'),
    },
    // Secret used to fingerprint visitors for unique-scan estimates.
    visitorSalt: e.VISITOR_SALT || e.DB_PASSWORD || 'local-only',

    // false = anyone can use the UI (rate limited, small quota). true = API key required.
    requireApiKey: bool(e.REQUIRE_API_KEY, onVercel), // on the live site, strangers cannot create links
    adminToken: e.ADMIN_TOKEN || '',
    publicMonthlyLimit: num(e.PUBLIC_MONTHLY_LIMIT, 1000),
    trustProxy: e.TRUST_PROXY || (onVercel ? '1' : ''),
    // Per client (API key, or IP address for guests), per minute. On serverless hosts each running
    // instance keeps its own counters, so treat these as a safety net rather than an exact quota.
    rateGeneralPerMin: num(e.RATE_GENERAL_PER_MIN, 240),
    rateCreatePerMin: num(e.RATE_CREATE_PER_MIN, 40),
    rateAuthPerMin: num(e.RATE_AUTH_PER_MIN, 20), // sign-in and sign-up attempts per minute per address
    rateAiPerMin: num(e.RATE_AI_PER_MIN, 15),

    // AI assistant (optional - everything works without it)
    anthropicKey: e.ANTHROPIC_API_KEY || '',
    model: e.ANTHROPIC_MODEL || 'claude-haiku-5-5',
    aiTimeoutMs: num(e.AI_TIMEOUT_MS, 12000),

    // Link + QR behaviour
    slugLength: num(e.SLUG_LENGTH, 6),
    defaultCountryCode: String(e.DEFAULT_COUNTRY_CODE || '234'),
    minContrast: num(e.MIN_CONTRAST, 5),
    minModulePx: num(e.MIN_MODULE_PX, 6),
    quietZone: 4, // modules; the QR standard minimum. Never lower this.
  };
}

module.exports = { loadConfig };
