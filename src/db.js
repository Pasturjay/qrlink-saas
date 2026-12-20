const crypto = require('crypto');
const mysql = require('mysql2/promise');

/**
 * Storage: MariaDB / MySQL.
 * Create the tables once by importing sql/qrlink_tables.sql (phpMyAdmin > Import).
 * The database constraints (UNIQUE slug, UNIQUE owner+destination+label) are the final guarantee
 * against duplicates, no matter how many server instances are running.
 */
const TABLES = ['owners', 'api_keys', 'links', 'scans', 'plans', 'users', 'user_tokens', 'payments', 'leads', 'audit_logs'];

function setupError(code, message, hint) {
  return Object.assign(new Error(message), { code, hint });
}

/** DB_SSL: "true" (default, encrypted and certificate checked), "noverify" (encrypted only), "false". */
function sslOption(mode) {
  if (mode === 'false') return undefined;
  return { rejectUnauthorized: mode !== 'noverify', minVersion: 'TLSv1.2' };
}

/** Creates the connection pool (no network traffic yet). Throws an error with a .hint when misconfigured. */
function connect(cfg) {
  const { host, port, name, user, password, ssl, poolSize } = cfg.db;
  if (!host || !name || !user) {
    throw setupError('db_not_configured', 'No database is configured.',
      'Add DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD under Vercel > Settings > Environment Variables and redeploy.');
  }

  // Keep the pool small: shared hosting limits connections, and each serverless instance has its own pool.
  const pool = mysql.createPool({
    host, port, user, password, database: name,
    ssl: sslOption(ssl),
    charset: 'utf8mb4',
    connectionLimit: poolSize,
    maxIdle: poolSize,
    idleTimeout: 30_000,
    connectTimeout: 10_000,
    enableKeepAlive: true,
  });

  const queries = (runner) => ({
    async get(sql, args = []) {
      const [rows] = await runner.execute(sql, args);
      return rows[0];
    },
    async all(sql, args = []) {
      const [rows] = await runner.execute(sql, args);
      return rows;
    },
    async run(sql, args = []) {
      const [r] = await runner.execute(sql, args);
      return { changes: r.affectedRows, lastInsertRowid: r.insertId };
    },
  });

  /** All-or-nothing transaction: fn receives { get, all, run }. Retried if the database reports a deadlock. */
  async function transaction(fn, attempt = 1) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await fn(queries(conn));
      await conn.commit();
      return result;
    } catch (err) {
      try { await conn.rollback(); } catch { /* connection already gone */ }
      if (err.code !== 'ER_LOCK_DEADLOCK' || attempt >= 3) throw err;
    } finally {
      conn.release();
    }
    return transaction(fn, attempt + 1);
  }

  return {
    ...queries(pool),
    transaction,
    /** Several statements, all-or-nothing. statements = [[sql, args], ...] */
    batch(statements) {
      return transaction(async (tx) => {
        for (const [sql, args] of statements) await tx.run(sql, args);
      });
    },
    /** Checks that the database is reachable and the tables exist. */
    async init() {
      for (const table of TABLES) {
        try {
          await pool.query(`SELECT 1 FROM ${table} LIMIT 0`);
          if (table === 'links') await pool.query('SELECT type, folder, page_json, blocked FROM links LIMIT 0');
        } catch (err) {
          if (err.code === 'ER_BAD_FIELD_ERROR') throw setupError('db_tables_missing', 'The database needs upgrade 2.', 'Import sql/002_upgrade.sql with phpMyAdmin, then reload this page.');
          if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
          throw setupError('db_tables_missing', `The table "${table}" does not exist.`,
            'Import sql/qrlink_tables.sql, then sql/002_upgrade.sql, with phpMyAdmin. Then reload this page.');
        }
      }
    },
    /** True when the connection to the database is encrypted. */
    async encrypted() {
      const [rows] = await pool.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
      return Boolean(rows[0] && rows[0].Value);
    },
    close() {
      return pool.end();
    },
  };
}

const isUniqueViolation = (err) => Boolean(err && err.code === 'ER_DUP_ENTRY');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function generateKey(kind) {
  const prefix = kind === 'publishable' ? 'qrl_pk_' : 'qrl_sk_';
  return prefix + crypto.randomBytes(24).toString('base64url');
}

/** Creates an owner (a customer/business) together with a secret and a publishable key. */
async function createOwner(db, { name, monthlyLimit = 50, plan = 'free', origins = '' }) {
  const now = Date.now();
  const secret = generateKey('secret');
  const publishable = generateKey('publishable');
  const key = 'INSERT INTO api_keys (owner_id, key_hash, key_prefix, kind, origins, created_at) VALUES (?,?,?,?,?,?)';
  const ownerId = await db.transaction(async (tx) => {
    const owner = await tx.run('INSERT INTO owners (name, plan, monthly_limit, created_at) VALUES (?,?,?,?)', [name, plan, monthlyLimit, now]);
    await tx.run(key, [owner.lastInsertRowid, sha256(secret), secret.slice(0, 12), 'secret', '', now]);
    await tx.run(key, [owner.lastInsertRowid, sha256(publishable), publishable.slice(0, 12), 'publishable', origins, now]);
    return owner.lastInsertRowid;
  });
  return { ownerId, secretKey: secret, publishableKey: publishable };
}

/** The shared account used when the server runs without required API keys. */
async function ensurePublicOwner(db, monthlyLimit) {
  const find = () => db.get('SELECT id FROM owners WHERE public_marker = 1');
  let row = await find();
  if (!row) {
    try {
      const r = await db.run("INSERT INTO owners (name, plan, monthly_limit, public_marker, created_at) VALUES ('__public__','public',?,1,?)", [monthlyLimit, Date.now()]);
      return r.lastInsertRowid;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      row = await find(); // another instance created it a moment ago
    }
  }
  await db.run('UPDATE owners SET monthly_limit = ? WHERE id = ?', [monthlyLimit, row.id]);
  return row.id;
}

module.exports = { connect, sha256, generateKey, createOwner, ensurePublicOwner, isUniqueViolation };
