// Canonical bundle digest and file-set normalization for R05.
//
// The digest algorithm is byte-for-byte identical to
// services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py
// (compute_bundle_digest) and SandboxRunner.computeBundleDigest:
//   for each regular file, sorted by relative POSIX path (UTF-8 bytewise):
//     update(relUtf8), update(0x00), update(sha256hex(fileBytes) as ASCII), update(0x0a)
//   bundleDigest = sha256hex(that concatenation)
//
// Path ordering uses an explicit UTF-8 byte comparator (Buffer.compare). All
// bundle paths are ASCII today, where this matches Python's UTF-8 byte order
// and Java's UTF-16 String order. For non-ASCII BMP paths Python and this
// module still agree (Java only differs for supplementary-plane characters,
// which do not occur in bundle paths).

import { createHash } from 'node:crypto';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** SHA-256 hex (lowercase) of a string (UTF-8), Buffer, or Uint8Array. */
export function sha256Hex(input) {
  const hash = createHash('sha256');
  if (typeof input === 'string') hash.update(Buffer.from(input, 'utf8'));
  else if (input instanceof Uint8Array) hash.update(input);
  else if (ArrayBuffer.isView(input)) {
    hash.update(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
  } else throw new TypeError('sha256Hex expects a string, Buffer, or Uint8Array');
  return hash.digest('hex');
}

/** Validate and normalize a bundle-relative POSIX path. */
export function normalizeBundlePath(value) {
  if (typeof value !== 'string') throw new TypeError(`bundle path must be a string: ${String(value)}`);
  if (value.length === 0) throw new Error('bundle path must not be empty');
  if (value.includes('\\')) throw new Error(`bundle path must use POSIX separators: ${value}`);
  if (value.includes('\0')) throw new Error(`bundle path must not contain NUL: ${value}`);
  if (value.startsWith('/')) throw new Error(`bundle path must be relative: ${value}`);
  if (/^[A-Za-z]:/.test(value)) throw new Error(`bundle path must not contain a drive prefix: ${value}`);
  const parts = value.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`bundle path must be normalized and relative: ${value}`);
  }
  return value;
}

/** UTF-8 bytewise path comparator (matches Python bytes sorting / Java unsigned UTF-8 compare). */
export function compareBundlePaths(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Normalize a file mode to an integer in 0..0o777 (default 0o644). */
export function normalizeFileMode(value, fallback = 0o644) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0o777) {
    throw new Error(`file mode must be an integer between 0 and 0o777: ${String(value)}`);
  }
  return value;
}

function toBuffer(value, label) {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  throw new TypeError(`${label} must be a Buffer or Uint8Array`);
}

function decodeBase64(value, label) {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a base64 string`);
  return Buffer.from(value, 'base64');
}

/**
 * Normalize any supported file-set shape into a duplicate-free array of
 * { path, mode, bytes: Buffer }. Supported shapes:
 *   - FileTreeArtifact: { kind: 'file-tree', files: [{ path, mode, base64 }] }
 *   - Map<path, Uint8Array|Buffer> (mode defaults to 0o644)
 *   - Map<path, { mode?, bytes: Uint8Array|Buffer }>
 *   - Array<{ path, bytes }> | Array<{ path, base64 }> (optional mode)
 */
export function normalizeFileEntries(files) {
  const raw = [];
  if (files instanceof Map) {
    for (const [rawPath, value] of files) {
      if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
        raw.push({ path: rawPath, mode: 0o644, bytes: toBuffer(value, `file bytes for ${String(rawPath)}`) });
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (value.bytes !== undefined) {
          raw.push({
            path: rawPath,
            mode: normalizeFileMode(value.mode),
            bytes: toBuffer(value.bytes, `file bytes for ${String(rawPath)}`),
          });
        } else if (value.base64 !== undefined) {
          raw.push({
            path: rawPath,
            mode: normalizeFileMode(value.mode),
            bytes: decodeBase64(value.base64, `file base64 for ${String(rawPath)}`),
          });
        } else {
          throw new TypeError(`Map value for ${String(rawPath)} must be bytes or { mode, bytes }`);
        }
      } else {
        throw new TypeError(`Map value for ${String(rawPath)} must be a Uint8Array/Buffer (or { mode, bytes })`);
      }
    }
  } else if (Array.isArray(files)) {
    for (const [index, entry] of files.entries()) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new TypeError(`file entry at index ${index} must be an object`);
      }
      let bytes;
      if (entry.bytes !== undefined) bytes = toBuffer(entry.bytes, `entry[${index}].bytes`);
      else if (entry.base64 !== undefined) bytes = decodeBase64(entry.base64, `entry[${index}].base64`);
      else throw new TypeError(`file entry at index ${index} must have bytes or base64`);
      raw.push({ path: entry.path, mode: normalizeFileMode(entry.mode), bytes });
    }
  } else if (files && typeof files === 'object' && files.kind === 'file-tree' && Array.isArray(files.files)) {
    for (const [index, file] of files.files.entries()) {
      if (!file || typeof file !== 'object') throw new TypeError(`file-tree entry at index ${index} must be an object`);
      raw.push({
        path: file.path,
        mode: normalizeFileMode(file.mode),
        bytes: decodeBase64(file.base64, `file-tree entry[${index}].base64`),
      });
    }
  } else {
    throw new TypeError('files must be a FileTreeArtifact, a Map, or an array of { path, bytes|base64 }');
  }

  const seen = new Set();
  const entries = [];
  for (const item of raw) {
    const path = normalizeBundlePath(item.path);
    if (seen.has(path)) throw new Error(`duplicate bundle path: ${path}`);
    seen.add(path);
    entries.push({ path, mode: item.mode, bytes: item.bytes });
  }
  return entries;
}

/**
 * Convert a FileTreeArtifact (or a Map / entries array) into a normalized
 * Map<path, { mode: number, bytes: Buffer }>.
 */
export function fileTreeToMap(files) {
  const map = new Map();
  for (const entry of normalizeFileEntries(files)) {
    map.set(entry.path, { mode: entry.mode, bytes: entry.bytes });
  }
  return map;
}

/**
 * Canonical bundle digest: files sorted by UTF-8 bytewise POSIX path; SHA-256
 * over relUtf8 + NUL + sha256hex(bytes) + LF for every file.
 */
export function computeBundleDigest(files) {
  const entries = normalizeFileEntries(files).sort((a, b) => compareBundlePaths(a.path, b.path));
  const outer = createHash('sha256');
  for (const entry of entries) {
    outer.update(Buffer.from(entry.path, 'utf8'));
    outer.update(Buffer.from([0]));
    outer.update(Buffer.from(sha256Hex(entry.bytes), 'ascii'));
    outer.update(Buffer.from('\n'));
  }
  return outer.digest('hex');
}

/** Content-addressed candidate label: 'cand-' + first 16 hex chars of bundleDigest. */
export function candidateVersionFor(bundleDigest) {
  if (typeof bundleDigest !== 'string' || !SHA256_HEX_RE.test(bundleDigest)) {
    throw new Error('bundleDigest must be a 64-character lowercase hex SHA-256 digest');
  }
  return `cand-${bundleDigest.slice(0, 16)}`;
}
