/**
 * Every failure the API returns has a stable code, a plain-English message,
 * and a hint telling the person exactly how to fix it.
 */
class AppError extends Error {
  constructor(status, code, message, hint = '') {
    super(message);
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

const bad = (code, message, hint) => new AppError(400, code, message, hint);

module.exports = { AppError, bad };
