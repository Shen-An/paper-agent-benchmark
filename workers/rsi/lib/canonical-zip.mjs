// Canonical STORED zip writer for candidate bundles (Node built-ins only).
//
// Every entry is sorted by UTF-8 bytewise POSIX path and written uncompressed
// (method 0 = STORE) with:
//   - DOS mtime fixed to 1980-01-01 00:00:00 (date 0x21, time 0)
//   - UTF-8 filename flag (general purpose bit 11 = 0x0800)
//   - Unix "version made by" ((3 << 8) | 20) and regular-file 0644 external attrs
//     ((0o100644) << 16) >>> 0
//   - no directory entries, no extra fields, no comments
// Only supports bundles < 4GB / < 65536 entries.

import { compareBundlePaths, normalizeFileEntries } from './canonical-digest.mjs';

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIRECTORY_HEADER_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const ZIP_VERSION = 20;
const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_METHOD_STORE = 0;
const DOS_TIME_1980_01_01 = 0;
const DOS_DATE_1980_01_01 = (0 << 9) | (1 << 5) | 1; // 0x21
const VERSION_MADE_BY_UNIX = (3 << 8) | ZIP_VERSION;
const CANONICAL_EXTERNAL_ATTR = ((0o100644) << 16) >>> 0;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

let crcTable = null;

function getCrcTable() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c >>> 0;
  }
  return crcTable;
}

/** Standard CRC-32 (IEEE 802.3, reflected polynomial 0xEDB88320). */
export function crc32(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('crc32 expects a Uint8Array or Buffer');
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = table[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeLocalHeader(out, position, item) {
  let pos = position;
  out.writeUInt32LE(LOCAL_FILE_HEADER_SIGNATURE, pos); pos += 4;
  out.writeUInt16LE(ZIP_VERSION, pos); pos += 2;
  out.writeUInt16LE(ZIP_FLAG_UTF8, pos); pos += 2;
  out.writeUInt16LE(ZIP_METHOD_STORE, pos); pos += 2;
  out.writeUInt16LE(DOS_TIME_1980_01_01, pos); pos += 2;
  out.writeUInt16LE(DOS_DATE_1980_01_01, pos); pos += 2;
  out.writeUInt32LE(item.crc, pos); pos += 4;
  out.writeUInt32LE(item.data.length, pos); pos += 4;
  out.writeUInt32LE(item.data.length, pos); pos += 4;
  out.writeUInt16LE(item.name.length, pos); pos += 2;
  out.writeUInt16LE(0, pos); pos += 2; // extra field length
  item.name.copy(out, pos); pos += item.name.length;
  item.data.copy(out, pos); pos += item.data.length;
  return pos;
}

function writeCentralHeader(out, position, item) {
  let pos = position;
  out.writeUInt32LE(CENTRAL_DIRECTORY_HEADER_SIGNATURE, pos); pos += 4;
  out.writeUInt16LE(VERSION_MADE_BY_UNIX, pos); pos += 2;
  out.writeUInt16LE(ZIP_VERSION, pos); pos += 2;
  out.writeUInt16LE(ZIP_FLAG_UTF8, pos); pos += 2;
  out.writeUInt16LE(ZIP_METHOD_STORE, pos); pos += 2;
  out.writeUInt16LE(DOS_TIME_1980_01_01, pos); pos += 2;
  out.writeUInt16LE(DOS_DATE_1980_01_01, pos); pos += 2;
  out.writeUInt32LE(item.crc, pos); pos += 4;
  out.writeUInt32LE(item.data.length, pos); pos += 4;
  out.writeUInt32LE(item.data.length, pos); pos += 4;
  out.writeUInt16LE(item.name.length, pos); pos += 2;
  out.writeUInt16LE(0, pos); pos += 2; // extra field length
  out.writeUInt16LE(0, pos); pos += 2; // file comment length
  out.writeUInt16LE(0, pos); pos += 2; // disk number start
  out.writeUInt16LE(0, pos); pos += 2; // internal file attributes
  out.writeUInt32LE(CANONICAL_EXTERNAL_ATTR, pos); pos += 4;
  out.writeUInt32LE(item.offset, pos); pos += 4;
  item.name.copy(out, pos); pos += item.name.length;
  return pos;
}

/**
 * Build a deterministic STORED zip Buffer from a FileTreeArtifact, a Map, or
 * an array of { path, bytes|base64 }. All file permissions normalize to 0644.
 */
export function buildCanonicalZip(files) {
  const entries = normalizeFileEntries(files).sort((a, b) => compareBundlePaths(a.path, b.path));
  if (entries.length > MAX_UINT16) {
    throw new RangeError('canonical zip supports at most 65535 entries');
  }
  const prepared = entries.map((entry) => {
    if (entry.bytes.length > MAX_UINT32) {
      throw new RangeError(`file too large for canonical zip: ${entry.path}`);
    }
    return {
      name: Buffer.from(entry.path, 'utf8'),
      data: entry.bytes,
      crc: crc32(entry.bytes),
      offset: 0,
    };
  });
  let localBytes = 0;
  let centralBytes = 0;
  for (const item of prepared) {
    localBytes += 30 + item.name.length + item.data.length;
    centralBytes += 46 + item.name.length;
  }
  const totalBytes = localBytes + centralBytes + 22;
  if (localBytes > MAX_UINT32 || centralBytes > MAX_UINT32 || totalBytes > MAX_UINT32) {
    throw new RangeError('canonical zip exceeds the 4GB limit');
  }

  const out = Buffer.alloc(totalBytes);
  let position = 0;
  for (const item of prepared) {
    item.offset = position;
    position = writeLocalHeader(out, position, item);
  }
  const centralOffset = position;
  for (const item of prepared) {
    position = writeCentralHeader(out, position, item);
  }
  const centralSize = position - centralOffset;

  out.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, position); position += 4;
  out.writeUInt16LE(0, position); position += 2; // number of this disk
  out.writeUInt16LE(0, position); position += 2; // disk where central directory starts
  out.writeUInt16LE(prepared.length, position); position += 2; // entries on this disk
  out.writeUInt16LE(prepared.length, position); position += 2; // total entries
  out.writeUInt32LE(centralSize, position); position += 4;
  out.writeUInt32LE(centralOffset, position); position += 4;
  out.writeUInt16LE(0, position); position += 2; // comment length
  if (position !== totalBytes) throw new Error('internal canonical zip size mismatch');
  return out;
}

/**
 * Build a canonical ARSI FileTreeArtifact ({ kind: 'file-tree', files }) with
 * entries sorted by UTF-8 path and mode fixed to 0644.
 */
export function buildFileTreeFromEntries(files) {
  const entries = normalizeFileEntries(files).sort((a, b) => compareBundlePaths(a.path, b.path));
  return {
    kind: 'file-tree',
    files: entries.map((entry) => ({
      path: entry.path,
      mode: 0o644,
      base64: entry.bytes.toString('base64'),
    })),
  };
}
