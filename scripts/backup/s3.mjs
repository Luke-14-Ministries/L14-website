// Supabase Storage over its S3 protocol, signed here with AWS Signature V4 so
// no package is needed (3 Dec 2026; used by storage-download.mjs and
// storage-upload.mjs, REBUILD.md). Credentials come from the environment:
// S3_ENDPOINT, S3_REGION, S3_KEY_ID, S3_SECRET.

import { createHash, createHmac } from 'node:crypto';

export function s3FromEnv(env = process.env) {
  const { S3_ENDPOINT, S3_REGION, S3_KEY_ID, S3_SECRET } = env;
  if (!S3_ENDPOINT || !S3_REGION || !S3_KEY_ID || !S3_SECRET) {
    throw new Error('Set S3_ENDPOINT, S3_REGION, S3_KEY_ID and S3_SECRET.');
  }
  return makeClient({ endpoint: S3_ENDPOINT, region: S3_REGION, keyId: S3_KEY_ID, secret: S3_SECRET });
}

const sha256hex = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
// RFC 3986: everything but unreserved characters is percent-encoded.
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function makeClient({ endpoint, region, keyId, secret }) {
  const base = new URL(endpoint.replace(/\/$/, ''));
  // S3 refuses a signature more than 15 minutes from its own clock. The
  // scheduled run of 6 Dec 2026 failed that way: this PC's clock was 7 hours
  // fast for a while. So sign with the SERVER's time: read its Date header
  // once and keep the difference.
  let skewMs = null;
  async function now() {
    if (skewMs === null) {
      const r = await fetch(`${base.origin}${base.pathname}/`, { method: 'HEAD' }).catch(() => null);
      const d = r && Date.parse(r.headers.get('date') ?? '');
      skewMs = Number.isFinite(d) ? d - Date.now() : 0;
      if (Math.abs(skewMs) > 60_000) {
        console.log(`storage: this PC's clock is ${Math.round(skewMs / 1000)} s off the server's; signing with the server's time`);
      }
    }
    return new Date(Date.now() + skewMs);
  }
  // method; [bucket, key]; query object; body (Buffer) and content type for PUT.
  return async function s3(method, segments, query = {}, body = null, contentType = null) {
    const path = base.pathname + (segments.length ? '/' + segments.map((p) => p.split('/').map(enc).join('/')).join('/') : '/');
    const qs = Object.keys(query)
      .sort()
      .map((k) => `${enc(k)}=${enc(query[k])}`)
      .join('&');
    const amzDate = (await now()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const day = amzDate.slice(0, 8);
    const headers = { host: base.host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD', 'x-amz-date': amzDate };
    if (contentType) headers['content-type'] = contentType;
    const signed = Object.keys(headers).sort();
    // Method, path, query, headers (each line ends in \n), signed names, payload.
    const canonicalHeaders = signed.map((h) => `${h}:${headers[h]}\n`).join('');
    const canonical = [method, path, qs, canonicalHeaders, signed.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
    const scope = `${day}/${region}/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n');
    const kSigning = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 's3'), 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(toSign).digest('hex');
    const auth = `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${signed.join(';')}, Signature=${signature}`;
    const url = `${base.origin}${path}${qs ? `?${qs}` : ''}`;
    const res = await fetch(url, { method, headers: { ...headers, authorization: auth }, body: body ?? undefined });
    if (!res.ok) {
      const text = (await res.text()).replace(/\s+/g, ' ').slice(0, 300);
      throw new Error(`Storage answered ${res.status} to ${method} ${segments[0] ?? 'the bucket list'}: ${text}`);
    }
    return res;
  };
}

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
export const xmlTags = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => unxml(m[1]));
export { sha256hex };
