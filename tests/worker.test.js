// Runs the real Worker (wrangler.jsonc) in workerd with local Durable Object,
// KV and rate-limit simulations. `npm test` builds dist/ first, because the
// static-assets binding serves it.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unstable_startWorker } from 'wrangler';

const root = fileURLToPath(new URL('..', import.meta.url));
let worker;

before(async () => {
	worker = await unstable_startWorker({
		config: `${root}/wrangler.jsonc`,
		dev: { persist: false, inspector: false, logLevel: 'warn' },
	});
	await worker.ready;
});

after(async () => {
	await worker?.dispose();
});

function get(path, headers = {}) {
	return worker.fetch(`http://eplus.test${path}`, { headers });
}

function post(path, body, headers = {}) {
	return worker.fetch(`http://eplus.test${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...headers },
		body: typeof body === 'string' ? body : JSON.stringify(body),
	});
}

async function sync(action, body) {
	const res = await post(`/api/sync/${action}`, body);
	const text = await res.text();
	return { status: res.status, body: res.headers.get('Content-Type')?.includes('json') ? JSON.parse(text) : text };
}

const sorted = (ids) => [...ids].sort();

describe('static client', () => {
	test('serves the health check', async () => {
		const res = await get('/health');
		assert.equal(res.status, 200);
		assert.equal(await res.text(), 'OK');
	});

	test('serves index.html at the root and for unknown paths', async () => {
		for (const path of ['/', '/some/deep/link']) {
			const res = await get(path);
			assert.equal(res.status, 200, path);
			assert.match(await res.text(), /<div id="app"><\/div>/, path);
		}
	});

	test('serves files from public/', async () => {
		const res = await get('/manifest.json');
		assert.equal(res.status, 200);
		assert.ok((await res.json()).name);
	});

	test('serves crawler files as text, not the single-page-app fallback', async () => {
		const expected = {
			'/robots.txt': /User-agent: \*\nAllow: \//,
			'/sitemap.xml': /<loc>https:\/\/eplus\.nirholas\.workers\.dev\/<\/loc>/,
			'/llms.txt': /^# eplus/,
			'/.well-known/security.txt': /^Contact: /,
		};
		for (const [path, pattern] of Object.entries(expected)) {
			const res = await get(path);
			assert.equal(res.status, 200, path);
			assert.doesNotMatch(res.headers.get('Content-Type') ?? '', /html/, path);
			assert.match(await res.text(), pattern, path);
		}
	});

	test('the page head carries a canonical link, description and structured data', async () => {
		const html = await (await get('/')).text();
		assert.match(html, /<link rel="canonical" href="https:\/\/eplus\.nirholas\.workers\.dev\/" \/>/);
		assert.match(html, /<meta name="description" content="eplus is a fast, light chat UI/);
		assert.match(html, /<meta property="og:image" content="https:\/\/eplus\.nirholas\.workers\.dev\/macos\/icon\.png"/);
		const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
		assert.equal(JSON.parse(ld)['@type'], 'SoftwareApplication');
	});

	test('answers CORS preflight on the APIs', async () => {
		const res = await worker.fetch('http://eplus.test/api/sync/get-items', {
			method: 'OPTIONS',
			headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' },
		});
		assert.equal(res.status, 204);
		assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
	});

	test('returns 404 for unknown API paths', async () => {
		assert.equal((await get('/api/nope')).status, 404);
		assert.equal((await post('/api/sync/nope', { token: 't' })).status, 404);
	});
});

describe('video byte ranges', () => {
	const video = readFileSync(new URL('../public/peace.mp4', import.meta.url));
	const bytes = async (res) => Buffer.from(await res.arrayBuffer());

	test('answers a Range request with 206 and exactly those bytes', async () => {
		const res = await get('/peace.mp4', { Range: 'bytes=1000-1999' });
		assert.equal(res.status, 206);
		assert.equal(res.headers.get('Content-Range'), `bytes 1000-1999/${video.length}`);
		assert.equal(res.headers.get('Content-Length'), '1000');
		assert.ok((await bytes(res)).equals(video.subarray(1000, 2000)));
	});

	test('handles open-ended and suffix ranges', async () => {
		const tail = await get('/peace.mp4', { Range: `bytes=${video.length - 10}-` });
		assert.equal(tail.status, 206);
		assert.ok((await bytes(tail)).equals(video.subarray(video.length - 10)));

		const suffix = await get('/peace.mp4', { Range: 'bytes=-500' });
		assert.equal(suffix.status, 206);
		assert.ok((await bytes(suffix)).equals(video.subarray(video.length - 500)));
	});

	test('rejects a range past the end with 416', async () => {
		const res = await get('/peace.mp4', { Range: `bytes=${video.length}-` });
		assert.equal(res.status, 416);
		assert.equal(res.headers.get('Content-Range'), `bytes */${video.length}`);
	});

	test('serves the whole file with Accept-Ranges when no range is asked for', async () => {
		const res = await get('/peace.mp4');
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('Accept-Ranges'), 'bytes');
		assert.equal((await bytes(res)).length, video.length);
	});
});

describe('sync API (port of sync/sync.go)', () => {
	test('rejects requests without a token or with bad JSON', async () => {
		assert.deepEqual(await sync('get-items', {}), { status: 400, body: 'Token is required' });
		assert.equal((await sync('get-items', '{nope')).status, 400);
		assert.equal((await sync('get-items', '[1]')).status, 400);
		assert.equal((await sync('get-items', { token: 'x'.repeat(201) })).status, 400);
	});

	test('an unknown token has no data', async () => {
		const token = randomUUID();
		assert.deepEqual((await sync('check-client-missing', { token, conversationIds: ['a'], messageIds: [] })).body, {
			missingConversationIds: [],
			missingMessageIds: [],
		});
		assert.deepEqual(
			(await sync('check-server-missing', { token, conversationIds: ['a'], messageIds: ['m'] })).body,
			{ missingConversationIds: ['a'], missingMessageIds: ['m'] }
		);
		assert.deepEqual((await sync('get-items', { token, conversationIds: ['a'], messageIds: [] })).body, {
			conversations: {},
			messages: {},
			apiKeys: {},
		});
	});

	test('full push, pull, update, delete cycle', async () => {
		const token = randomUUID();
		const conversations = { c1: { id: 'c1', name: 'first' }, c2: { id: 'c2', name: 'second' } };
		const messages = { m1: { id: 'm1', content: 'hi' } };

		assert.deepEqual((await sync('send-items', { token, conversations, messages })).body, { success: true });

		const serverMissing = await sync('check-server-missing', {
			token,
			conversationIds: ['c1', 'c3'],
			messageIds: ['m1', 'm2'],
		});
		assert.deepEqual(serverMissing.body, { missingConversationIds: ['c3'], missingMessageIds: ['m2'] });

		// A second device that only has c1 is missing c2 and m1.
		const clientMissing = await sync('check-client-missing', { token, conversationIds: ['c1'], messageIds: [] });
		assert.deepEqual(sorted(clientMissing.body.missingConversationIds), ['c2']);
		assert.deepEqual(clientMissing.body.missingMessageIds, ['m1']);

		const items = await sync('get-items', { token, conversationIds: ['c1', 'c2', 'zz'], messageIds: ['m1'] });
		assert.deepEqual(items.body, { conversations, messages, apiKeys: {} });

		// Updating an existing item marks it modified: every device is offered it again,
		// and the flag itself never leaks into the item.
		await sync('send-single-item', { token, conversation: { id: 'c1', name: 'renamed' } });
		const afterUpdate = await sync('check-client-missing', {
			token,
			conversationIds: ['c1', 'c2'],
			messageIds: ['m1'],
		});
		assert.deepEqual(afterUpdate.body, { missingConversationIds: ['c1'], missingMessageIds: [] });
		const renamed = await sync('get-items', { token, conversationIds: ['c1'], messageIds: [] });
		assert.deepEqual(renamed.body.conversations.c1, { id: 'c1', name: 'renamed' });

		// Deleting leaves a minimal tombstone that is always offered to clients.
		const before = Math.floor(Date.now() / 1000);
		await sync('delete-single-item', { token, conversationId: 'c2' });
		const tomb = await sync('get-items', { token, conversationIds: ['c2'], messageIds: [] });
		assert.equal(tomb.body.conversations.c2.deleted, true);
		assert.ok(tomb.body.conversations.c2.deletedAt >= before);
		assert.deepEqual(Object.keys(tomb.body.conversations.c2).sort(), ['deleted', 'deletedAt', 'id']);
		const offered = await sync('check-client-missing', { token, conversationIds: ['c2'], messageIds: [] });
		assert.ok(offered.body.missingConversationIds.includes('c2'));

		// Tombstones count as known to the server and are never resurrected.
		assert.deepEqual(
			(await sync('check-server-missing', { token, conversationIds: ['c2'], messageIds: [] })).body
				.missingConversationIds,
			[]
		);
		await sync('send-items', { token, conversations: { c2: { id: 'c2', name: 'back' } } });
		assert.deepEqual((await sync('send-single-item', { token, conversation: { id: 'c2' } })).body, {
			success: true,
		});
		const still = await sync('get-items', { token, conversationIds: ['c2'], messageIds: [] });
		assert.equal(still.body.conversations.c2.deleted, true);

		// Deleting an id the server never had is a no-op.
		await sync('delete-single-item', { token, messageId: 'never' });
		assert.deepEqual((await sync('get-items', { token, conversationIds: [], messageIds: ['never'] })).body.messages, {});
	});

	test('stores and replaces API keys', async () => {
		const token = randomUUID();
		await sync('send-single-item', { token, apiKeys: { openai: 'enc-1', groq: 'enc-2' } });
		await sync('send-single-item', { token, apiKeys: { anthropic: 'enc-3' } });
		const { body } = await sync('get-items', { token, conversationIds: [], messageIds: [] });
		assert.deepEqual(body.apiKeys, { anthropic: 'enc-3' });
	});

	test('validates send-single-item and delete-single-item', async () => {
		const token = randomUUID();
		assert.equal((await sync('send-single-item', { token })).status, 400);
		assert.deepEqual(await sync('send-single-item', { token, message: { content: 'no id' } }), {
			status: 400,
			body: 'Message ID is required',
		});
		assert.equal((await sync('send-single-item', { token, apiKeys: { openai: 5 } })).status, 400);
		assert.equal((await sync('delete-single-item', { token })).status, 400);
		assert.equal((await sync('send-items', { token, conversations: ['not', 'a', 'map'] })).status, 400);
	});

	test('round-trips items larger than one SQLite value, including astral characters', async () => {
		const token = randomUUID();
		// 499,999 ASCII units then emoji: the first chunk boundary lands inside a surrogate pair.
		const content = 'a'.repeat(499_999 - '{"id":"big","content":"'.length) + '😀'.repeat(600_000);
		await sync('send-single-item', { token, message: { id: 'big', content } });
		const { body } = await sync('get-items', { token, conversationIds: [], messageIds: ['big'] });
		assert.equal(body.messages.big.content.length, content.length);
		assert.equal(body.messages.big.content, content);
	});

	test('keeps each token isolated', async () => {
		const a = randomUUID();
		const b = randomUUID();
		await sync('send-items', { token: a, conversations: { x: { id: 'x' } } });
		const { body } = await sync('check-client-missing', { token: b, conversationIds: [], messageIds: [] });
		assert.deepEqual(body.missingConversationIds, []);
	});
});

describe('share API', () => {
	const ip = { 'CF-Connecting-IP': '203.0.113.7' };

	test('stores a conversation and serves it back by id', async () => {
		const encoded = 'H4sIA' + 'x'.repeat(5000);
		const created = await post('/api/share', encoded, { ...ip, 'Content-Type': 'text/plain' });
		assert.equal(created.status, 201);
		const { id } = await created.json();
		assert.match(id, /^[A-Za-z0-9]{12}$/);

		const res = await get(`/api/share/${id}`);
		assert.equal(res.status, 200);
		assert.equal(await res.text(), encoded);
		assert.match(res.headers.get('Cache-Control'), /immutable/);
	});

	test('rejects empty, oversized, malformed and unknown shares', async () => {
		assert.equal((await post('/api/share', '   ', ip)).status, 400);
		assert.equal((await post('/api/share', 'x'.repeat(5 * 1024 * 1024 + 1), ip)).status, 413);
		assert.equal((await get('/api/share/not-a-valid-id')).status, 400);
		assert.equal((await get('/api/share/AAAAAAAAAAAA')).status, 404);
		assert.equal((await get('/api/share')).status, 405);
	});

	test('rate-limits share creation per address', async () => {
		const flood = { 'CF-Connecting-IP': '198.51.100.23' };
		const statuses = [];
		for (let i = 0; i < 11; i++) statuses.push((await post('/api/share', `share ${i}`, flood)).status);
		assert.deepEqual(statuses.slice(0, 10), Array(10).fill(201));
		assert.equal(statuses[10], 429);
	});
});
