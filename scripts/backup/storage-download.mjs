// Off-site backup: download every object in every Supabase Storage bucket
// (3 Dec 2026; REBUILD.md). Supabase's own daily backups skip Storage, so the
// photo files had no copy anywhere else.
//
//   node storage-download.mjs <outDir>
//
// Reads S3_ENDPOINT, S3_REGION, S3_KEY_ID and S3_SECRET from the environment
// (backup.ps1 passes them; never on the command line). Writes
// <outDir>/files/<bucket>/<key> and <outDir>/files-manifest.json
// ({ buckets: { id: { files, bytes } }, files: [{ bucket, key, bytes, sha256 }] }).
// Read only: it lists and gets, nothing else. Exits 1 with a reason on any
// failure, so the backup run stops rather than saving a partial copy.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { s3FromEnv, xmlTags, sha256hex } from './s3.mjs';

const outDir = process.argv[2];
if (!outDir) {
  console.error('usage: node storage-download.mjs <outDir>, with S3_ENDPOINT, S3_REGION, S3_KEY_ID and S3_SECRET set');
  process.exit(2);
}

async function main() {
  const s3 = s3FromEnv();
  const filesRoot = resolve(outDir, 'files');
  mkdirSync(filesRoot, { recursive: true });
  const buckets = xmlTags(await (await s3('GET', [])).text(), 'Name');
  const manifest = { buckets: {}, files: [] };
  for (const bucket of buckets) {
    manifest.buckets[bucket] = { files: 0, bytes: 0 };
    let token = null;
    do {
      const q = { 'list-type': '2', 'max-keys': '1000' };
      if (token) q['continuation-token'] = token;
      const xml = await (await s3('GET', [bucket], q)).text();
      for (const block of xmlTags(xml, 'Contents')) {
        const key = xmlTags(block, 'Key')[0];
        if (!key || key.endsWith('/')) continue;
        const data = Buffer.from(await (await s3('GET', [bucket, key])).arrayBuffer());
        const target = resolve(filesRoot, bucket, ...key.split('/'));
        if (!target.startsWith(filesRoot + sep)) throw new Error(`An object key leaves the folder: ${bucket}/${key}`);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, data);
        manifest.files.push({ bucket, key, bytes: data.length, sha256: sha256hex(data) });
        manifest.buckets[bucket].files += 1;
        manifest.buckets[bucket].bytes += data.length;
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlTags(xml, 'NextContinuationToken')[0] ?? null : null;
    } while (token);
  }
  writeFileSync(join(outDir, 'files-manifest.json'), JSON.stringify(manifest, null, 1));
  console.log(`storage: ${buckets.length} buckets, ${manifest.files.length} files`);
}

// exitCode, not exit(): exiting while fetch is still closing its handles
// tripped a Node assertion on Windows (6 Dec 2026).
main().catch((err) => {
  console.error(String(err?.message ?? err));
  process.exitCode = 1;
});
