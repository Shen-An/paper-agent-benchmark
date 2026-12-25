// Small error helpers shared by the paper-benchmark evaluator bridge modules.

/** Create an Error carrying a stable machine-readable `code`. */
export function codedError(code, message, extra = {}) {
  const error = new Error(message || code);
  error.code = code;
  if (extra && typeof extra === 'object') {
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) error[key] = value;
    }
  }
  return error;
}

/** True for Node fs ENOENT errors (also accepts test doubles that only set `code`). */
export function isEnoent(error) {
  return Boolean(error && typeof error === 'object' && error.code === 'ENOENT');
}
