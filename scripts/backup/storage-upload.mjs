// Put a backup's Storage files back (3 Dec 2026; REBUILD.md case (a), and
// restore-test.ps1 against a throwaway local Supabase).
//
//   node storage-upload.mjs <unpacked backup folder>
//
// Reads <folder>/manifest.json (or files-manifest.json) and uploads every file
// from <folder>/files/<bucket>/<key> to the same bucket and key, after
// checking its SHA-256 against the manifest. The buckets must exist (they
// come back with data.sql, as rows of storage.buckets). Overwrites an object
// with the same key. Credentials from S3_ENDPOINT, S3_REGION, S3_KEY_ID and
// S3_SECRET (the NEW project's Storage S3 key). Prints a count; exits 1 on
// the first failure.

import { existsSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { s3FromEnv, sha256hex } from './s3.mjs';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node storage-upload.mjs <unpacked backup folder>, with S3_ENDPOINT, S3_REGION, S3_KEY_ID and S3_SECRET set');
  process.exit(2);
}

const TYPES = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.heic': 'image/heic', '.pdf': 'application/pdf',
};

async function main() {
  const s3 = s3FromEnv();
  const mf = ['manifest.json', 'files-manifest.json'].map((f) => join(dir, f)).find((f) => existsSync(f));
  if (!mf) throw new Error('No manifest.json in that folder.');
  const files = JSON.parse(readFileSync(mf, 'utf8').replace(/^﻿/, '')).files ?? [];
  let n = 0;
  for (const f of files) {
    const data = readFileSync(join(dir, 'files', f.bucket, ...f.key.split('/')));
    if (sha256hex(data) !== f.sha256) throw new Error(`${f.bucket}/${f.key} does not match its SHA-256; not uploaded.`);
    await s3('PUT', [f.bucket, f.key], {}, data, TYPES[extname(f.key).toLowerCase()] ?? 'application/octet-stream');
    n += 1;
  }
  console.log(`storage: ${n} files uploaded`);
}

// exitCode, not exit(): exiting while fetch is still closing its handles
// tripped a Node assertion on Windows (6 Dec 2026).
main().catch((err) => {
  console.error(String(err?.message ?? err));
  process.exitCode = 1;
});
