const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');

const html = readFileSync(join(__dirname, '../agentteam/index.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const script = scripts.at(-1)[1];
const originalHref = html.match(/id="buy-huma"[^>]*href="([^"]+)"/)[1];

function visit(search, { storage = new Map(), href = originalHref, now = 10000000,
                         blocked = false } = {}) {
  const link = { href };
  runInNewContext(script, {
    URL, URLSearchParams,
    Date: { now: () => now },
    window: { location: { search } },
    document: { getElementById: id => { assert.equal(id, 'buy-huma'); return link; } },
    sessionStorage: {
      getItem: key => { if (blocked) throw new Error('blocked'); return storage.get(key); },
      setItem: (key, value) => { if (blocked) throw new Error('blocked'); storage.set(key, value); },
    },
  });
  return { url: new URL(link.href), storage };
}

test('carries only the three bounded tags and a separate internal entry across subdomains', () => {
  const { url, storage } = visit('?utm_source=zhihu&utm_medium=answer&utm_campaign=kit_dec' +
                               '&email=private@example.com&next=https://example.com');
  assert.equal(url.origin, 'https://huma.ipengai.cn');
  assert.equal(url.pathname, '/checkout');
  assert.deepEqual([...url.searchParams.keys()].sort(),
    ['sku', 'entry_point', 'utm_source', 'utm_medium', 'utm_campaign'].sort());
  assert.equal(url.searchParams.get('utm_source'), 'zhihu');
  assert.equal(url.searchParams.get('entry_point'), 'agentteam_product');
  assert.equal(url.searchParams.get('sku'), 'agentteam_kit');
  assert.doesNotMatch([...storage.values()].join(), /private|https:/);
});

test('unmarked traffic does not impersonate any external channel', () => {
  const { url, storage } = visit('');
  assert.equal(url.searchParams.has('utm_source'), false);
  assert.equal(url.searchParams.get('entry_point'), 'agentteam_product');
  assert.equal(storage.size, 0);
});

test('illegal, duplicate, oversized and identity-like tags are rejected', () => {
  for (const search of ['?utm_source=madeup', '?utm_source=zhihu&utm_source=wechat',
    '?utm_source=zhihu&utm_medium=%3Cscript%3E',
    '?utm_source=zhihu&utm_campaign=user%40example.com',
    '?utm_source=zhihu&utm_campaign=' + 'x'.repeat(65)]) {
    assert.equal(visit(search).url.searchParams.has('utm_source'), false);
  }
});

test('refresh and in-tab navigation preserve first labels until the fixed window expires', () => {
  const { storage } = visit('?utm_source=zhihu&utm_campaign=first');
  assert.equal(visit('', { storage }).url.searchParams.get('utm_campaign'), 'first');
  assert.equal(visit('?utm_source=wechat', { storage }).url.searchParams.get('utm_source'), 'zhihu');
  assert.equal(visit('?utm_source=wechat', { storage, now: 11800001 })
    .url.searchParams.get('utm_source'), 'wechat');
});

test('destination campaign is never overwritten or merged with another campaign', () => {
  const { url } = visit('?utm_source=zhihu&utm_campaign=first', {
    href: originalHref + '&utm_source=wechat&entry_point=existing',
  });
  assert.equal(url.searchParams.get('utm_source'), 'wechat');
  assert.equal(url.searchParams.has('utm_campaign'), false);
  assert.equal(url.searchParams.get('entry_point'), 'existing');
});

test('blocked or corrupt sessionStorage still allows tagged checkout', () => {
  assert.equal(visit('?utm_source=zhihu', { blocked: true }).url.searchParams.get('utm_source'), 'zhihu');
  const storage = new Map([['agentteam_campaign_v1', 'broken-json']]);
  assert.equal(visit('?utm_source=zhihu', { storage }).url.searchParams.get('utm_source'), 'zhihu');
});

test('never adds campaign tags to an unrelated destination', () => {
  const { url } = visit('?utm_source=zhihu', { href: 'https://example.invalid/checkout?sku=other' });
  assert.equal(url.searchParams.has('utm_source'), false);
  assert.equal(url.searchParams.get('sku'), 'other');
});
