/** Website accounts: password hashing, cookie sessions, one-time reset links. */
const crypto = require('crypto');
const { promisify } = require('util');
const { AppError, bad } = require('../errors');
const { sha256, isUniqueViolation } = require('../db');

const scrypt = promisify(crypto.scrypt);
const SESSION_MS = 14 * 86400000;
const RESET_MS = 60 * 60000;
const COOKIE = 'qrl_session';

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

async function checkPassword(password, stored) {
  const [, salt, hash] = String(stored).split('$');
  const want = Buffer.from(hash || '', 'base64');
  if (want.length !== 64) return false;
  return crypto.timingSafeEqual(await scrypt(String(password), Buffer.from(salt, 'base64'), 64), want);
}

function validPassword(p) {
  if (typeof p !== 'string' || p.length < 10 || p.length > 200) throw bad('password_weak', 'Use a password of at least 10 characters.', 'A few unrelated words work well.');
  return p;
}
const cleanEmail = (e) => String(e || '').trim().toLowerCase();

function createAuth({ db, cfg }) {
  const secure = cfg.baseUrl.startsWith('https://');
  const cookie = (value, maxAge) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const readCookie = (req) => {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`).exec(req.get('cookie') || '');
    return m ? m[1] : '';
  };

  async function issueToken(userId, purpose, ttl) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    await db.run('INSERT INTO user_tokens (token_hash, user_id, purpose, expires_at, created_at) VALUES (?,?,?,?,?)', [sha256(token), userId, purpose, now + ttl, now]);
    return token;
  }

  async function startSession(res, userId) {
    await db.run('DELETE FROM user_tokens WHERE user_id = ? AND expires_at < ?', [userId, Date.now()]);
    res.append('Set-Cookie', cookie(await issueToken(userId, 'session', SESSION_MS), SESSION_MS / 1000));
  }

  async function register({ name, business, email, password }) {
    email = cleanEmail(email);
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) || email.length > 190) throw bad('email_invalid', 'Enter a valid email address.', '');
    validPassword(password);
    const fullName = String(name || '').trim().slice(0, 120);
    if (!fullName) throw bad('name_required', 'Enter your name.', '');
    const hash = await hashPassword(password);
    const now = Date.now();
    try {
      return await db.transaction(async (tx) => {
        const owner = await tx.run("INSERT INTO owners (name, plan, monthly_limit, saas, created_at) VALUES (?, 'free', 0, 1, ?)",
          [(String(business || '').trim() || fullName).slice(0, 80), now]);
        const user = await tx.run('INSERT INTO users (owner_id, email, password_hash, full_name, created_at) VALUES (?,?,?,?,?)',
          [owner.lastInsertRowid, email, hash, fullName, now]);
        return user.lastInsertRowid;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, 'email_taken', 'An account with that email already exists.', 'Sign in instead.');
      throw err;
    }
  }

  async function login(email, password) {
    const wrong = new AppError(401, 'login_failed', 'That email or password is not right.', '');
    const user = await db.get('SELECT u.*, o.active FROM users u JOIN owners o ON o.id = u.owner_id WHERE u.email = ?', [cleanEmail(email)]);
    if (!user) {
      await hashPassword(String(password || '')); // same work either way, so timing does not reveal which emails exist
      throw wrong;
    }
    if (user.locked_until > Date.now()) throw new AppError(429, 'locked', 'Too many wrong passwords.', 'Wait 15 minutes and try again.');
    if (!(await checkPassword(password, user.password_hash))) {
      const fails = user.failed_logins + 1;
      await db.run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', [fails >= 10 ? 0 : fails, fails >= 10 ? Date.now() + 15 * 60000 : 0, user.id]);
      throw wrong;
    }
    if (!user.active) throw new AppError(403, 'suspended', 'This account is suspended.', 'Contact support.');
    await db.run('UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = ?', [user.id]);
    return user.id;
  }

  /** Express middleware: sets req.user and req.owner from the session cookie. */
  async function requireUser(req, res, next) {
    const token = readCookie(req);
    const row = token && (await db.get(
      `SELECT u.id, u.email, u.full_name, u.is_admin, u.owner_id, o.name, o.plan, o.monthly_limit, o.saas, o.plan_expires_at, o.active
       FROM user_tokens t JOIN users u ON u.id = t.user_id JOIN owners o ON o.id = u.owner_id
       WHERE t.token_hash = ? AND t.purpose = 'session' AND t.expires_at > ?`, [sha256(token), Date.now()]));
    if (!row || !row.active) return next(new AppError(401, 'signed_out', 'Please sign in.', ''));
    req.user = { id: row.id, email: row.email, name: row.full_name, isAdmin: Boolean(row.is_admin) };
    req.owner = { id: row.owner_id, name: row.name, plan: row.plan, monthly_limit: row.monthly_limit, saas: row.saas };
    next();
  }

  async function logout(req, res) {
    const token = readCookie(req);
    if (token) await db.run('DELETE FROM user_tokens WHERE token_hash = ?', [sha256(token)]);
    res.append('Set-Cookie', cookie('', 0));
  }

  async function changePassword(userId, current, next) {
    const user = await db.get('SELECT password_hash FROM users WHERE id = ?', [userId]);
    if (!(await checkPassword(current, user.password_hash))) throw bad('password_wrong', 'Your current password is not right.', '');
    await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(validPassword(next)), userId]);
    await db.run('DELETE FROM user_tokens WHERE user_id = ?', [userId]);
  }

  /** No email service yet: an administrator creates the link and sends it to the customer. */
  async function resetLink(userId) {
    await db.run("DELETE FROM user_tokens WHERE user_id = ? AND purpose = 'reset_password'", [userId]);
    return `${cfg.baseUrl}/reset#${await issueToken(userId, 'reset_password', RESET_MS)}`;
  }

  async function reset(token, password) {
    validPassword(password);
    const hash = await hashPassword(password);
    await db.transaction(async (tx) => {
      const t = await tx.get("SELECT user_id FROM user_tokens WHERE token_hash = ? AND purpose = 'reset_password' AND expires_at > ? FOR UPDATE", [sha256(String(token || '')), Date.now()]);
      if (!t) throw bad('reset_invalid', 'That reset link has expired or was already used.', 'Ask for a new one.');
      await tx.run('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = 0 WHERE id = ?', [hash, t.user_id]);
      await tx.run('DELETE FROM user_tokens WHERE user_id = ?', [t.user_id]);
    });
  }

  return { register, login, startSession, requireUser, logout, changePassword, resetLink, reset };
}

module.exports = { createAuth, hashPassword, checkPassword };
