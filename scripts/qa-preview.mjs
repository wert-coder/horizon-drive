// Link-preview QA: verifies the Open Graph / Twitter card metadata and the
// 1200×630 share image are present and fetchable. No dependencies.
//
// Usage:
//   node scripts/qa-preview.mjs [url]

const base = process.argv[2] ?? 'http://127.0.0.1:4173/';
const baseUrl = new URL(base);

function readMeta(html) {
  const meta = new Map();
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs = {};
    for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
    }
    const key = (attrs.property ?? attrs.name ?? '').toLowerCase();
    if (key) meta.set(key, attrs.content ?? '');
  }
  return meta;
}

function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const len = buf.readUInt16BE(i + 2);
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

const response = await fetch(baseUrl, {
  redirect: 'follow',
  headers: { 'user-agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)' },
});
check('page responds for a crawler', response.ok, `${response.status} ${response.headers.get('content-type') ?? ''}`);
const html = await response.text();
const meta = readMeta(html);

const ogTitle = meta.get('og:title') ?? '';
const ogDescription = meta.get('og:description') ?? '';
const ogUrl = meta.get('og:url') ?? '';
const ogImage = meta.get('og:image') ?? '';
const canonical = html.match(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i)?.[1] ?? '';

check('og:type is website', meta.get('og:type') === 'website', meta.get('og:type'));
check('og:site_name present', (meta.get('og:site_name') ?? '').length > 0, meta.get('og:site_name'));
check('og:title present', ogTitle.toUpperCase().includes('HORIZON DRIVE'), ogTitle);
check('og:description is substantial', ogDescription.length >= 60, `${ogDescription.length} chars`);
check('og:url is absolute HTTPS', ogUrl.startsWith('https://'), ogUrl);
check('og:image is absolute HTTPS', ogImage.startsWith('https://'), ogImage);
check('og:image type is jpeg', meta.get('og:image:type') === 'image/jpeg', meta.get('og:image:type'));
check('og:image dimensions declared', meta.get('og:image:width') === '1200' && meta.get('og:image:height') === '630', `${meta.get('og:image:width')}×${meta.get('og:image:height')}`);
check('og:image alt present', (meta.get('og:image:alt') ?? '').length >= 20, `${(meta.get('og:image:alt') ?? '').length} chars`);
check('twitter:card is summary_large_image', meta.get('twitter:card') === 'summary_large_image', meta.get('twitter:card'));
check('twitter:title present', (meta.get('twitter:title') ?? '').length > 0, meta.get('twitter:title'));
check('twitter:description is substantial', (meta.get('twitter:description') ?? '').length >= 60, `${(meta.get('twitter:description') ?? '').length} chars`);
check('twitter:image matches og:image', meta.get('twitter:image') === ogImage, meta.get('twitter:image'));
check('canonical matches og:url', canonical === ogUrl, canonical);

const jsonLd = html.match(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
let gameSchema = null;
try {
  gameSchema = jsonLd ? JSON.parse(jsonLd) : null;
} catch {
  gameSchema = null;
}
check('VideoGame JSON-LD parses', gameSchema?.['@type'] === 'VideoGame', gameSchema?.name ?? 'missing');
check('VideoGame JSON-LD is free', gameSchema?.offers?.price === '0', gameSchema?.offers?.price);

let image = null;
let imageError = '';
if (ogImage) {
  try {
    const imageUrl = new URL(new URL(ogImage).pathname, baseUrl.origin);
    const imageResponse = await fetch(imageUrl);
    const type = imageResponse.headers.get('content-type') ?? '';
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    const size = jpegSize(bytes);
    image = { ok: imageResponse.ok, type, bytes: bytes.length, ...size };
    check('share image fetches', imageResponse.ok, `${imageResponse.status} ${type}`);
    check('share image is JPEG', type.includes('image/jpeg'), type);
    check('share image is 1200×630', size?.width === 1200 && size?.height === 630, size ? `${size.width}×${size.height}` : 'unreadable');
    check('share image size is preview-friendly', bytes.length >= 10_000 && bytes.length <= 5_000_000, `${(bytes.length / 1024).toFixed(1)} kB`);
  } catch (error) {
    imageError = error instanceof Error ? error.message : String(error);
  }
} else {
  imageError = 'og:image missing';
}
if (imageError) check('share image is reachable', false, imageError);

for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
}
const failed = checks.filter((c) => !c.ok).length;
console.log(
  failed
    ? `PREVIEW QA FAIL — ${failed}/${checks.length} checks`
    : `PREVIEW QA PASS — ${checks.length} checks`,
);
if (failed) process.exit(1);
