import { serveWithRanges } from './ranges.js';
import { ACTIONS, RATE_LIMITED_ACTIONS } from './sync-store.js';

export { SyncStore } from './sync-store.js';

// The hosted eplus deployment: static client from ./dist plus two first-party APIs.
//   /api/sync/*       chat + key sync, one Durable Object per sync token (port of sync/sync.go)
//   /api/share        short links for shared conversations, stored in Workers KV
//   /peace.mp4        served with byte ranges so Safari can play it
// Everything else is answered by the static assets binding before this code runs
// (see run_worker_first in wrangler.jsonc).

const MAX_SYNC_BODY_BYTES = 50 * 1024 * 1024;
const MAX_SHARE_BYTES = 5 * 1024 * 1024;
const MAX_TOKEN_LENGTH = 200;
const SHARE_ID_LENGTH = 12;
const SHARE_ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const SHARE_ID_PATTERN = new RegExp(`^[A-Za-z0-9]{${SHARE_ID_LENGTH}}$`);

const CORS_HEADERS = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
	'Access-Control-Allow-Headers': '*',
	'Access-Control-Max-Age': '300',
};

function respond(body, status = 200, headers = {}) {
	const isText = typeof body === 'string';
	return new Response(isText ? body : JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': isText ? 'text/plain; charset=utf-8' : 'application/json',
			...CORS_HEADERS,
			...headers,
		},
	});
}

function clientIp(request) {
	return request.headers.get('CF-Connecting-IP') || 'unknown';
}

async function overLimit(limiter, request) {
	const { success } = await limiter.limit({ key: clientIp(request) });
	return !success;
}

// Reads the body with a hard byte cap, whatever Content-Length claims.
async function readCapped(request, maxBytes) {
	const declared = Number(request.headers.get('Content-Length'));
	if (declared > maxBytes) return null;
	const buffer = await request.arrayBuffer();
	if (buffer.byteLength > maxBytes) return null;
	return new TextDecoder().decode(buffer);
}

function newShareId() {
	const out = [];
	const bytes = new Uint8Array(SHARE_ID_LENGTH * 2);
	// 62 symbols: reject bytes >= 248 so every symbol is equally likely.
	while (out.length < SHARE_ID_LENGTH) {
		crypto.getRandomValues(bytes);
		for (const b of bytes) {
			if (b < 248 && out.length < SHARE_ID_LENGTH) out.push(SHARE_ID_ALPHABET[b % 62]);
		}
	}
	return out.join('');
}

async function handleSync(request, env, action) {
	if (request.method !== 'POST') return respond('Method not allowed', 405, { Allow: 'POST, OPTIONS' });
	if (!ACTIONS[action]) return respond(`Unknown sync action: ${action}`, 404);
	if (RATE_LIMITED_ACTIONS.has(action) && (await overLimit(env.SYNC_READ_LIMITER, request))) {
		return respond('Too many requests', 429, { 'Retry-After': '60' });
	}

	const text = await readCapped(request, MAX_SYNC_BODY_BYTES);
	if (text === null) return respond('Request body too large', 413);
	let req;
	try {
		req = JSON.parse(text);
	} catch (err) {
		return respond(`failed to parse JSON: ${err.message}`, 400);
	}
	if (req === null || typeof req !== 'object' || Array.isArray(req)) {
		return respond('failed to parse JSON: expected an object', 400);
	}
	if (typeof req.token !== 'string' || req.token === '') return respond('Token is required', 400);
	if (req.token.length > MAX_TOKEN_LENGTH) return respond('Token is too long', 400);

	const store = env.SYNC_STORE.get(env.SYNC_STORE.idFromName(req.token));
	const { status, body } = await store.handle(action, req);
	return respond(body, status);
}

async function createShare(request, env) {
	if (await overLimit(env.SHARE_WRITE_LIMITER, request)) {
		return respond('Too many shares from this address, try again in a minute', 429, { 'Retry-After': '60' });
	}
	const content = await readCapped(request, MAX_SHARE_BYTES);
	if (content === null) return respond('Shared conversation is too large', 413);
	if (content.trim() === '') return respond('Nothing to share', 400);

	let id = newShareId();
	// 62^12 ids make a collision vanishingly unlikely; checking costs one read and rules it out.
	while ((await env.SHARES.get(id)) !== null) id = newShareId();
	await env.SHARES.put(id, content, { metadata: { createdAt: Date.now() } });
	return respond({ id }, 201);
}

async function readShare(env, id) {
	if (!SHARE_ID_PATTERN.test(id)) return respond('Invalid share id', 400);
	const content = await env.SHARES.get(id, { cacheTtl: 86400 });
	if (content === null) return respond('Shared conversation not found', 404);
	// Shares are immutable once written.
	return respond(content, 200, { 'Cache-Control': 'public, max-age=31536000, immutable' });
}

export default {
	async fetch(request, env) {
		const { pathname } = new URL(request.url);

		if (pathname === '/health') return respond('OK');
		if (pathname === '/peace.mp4') return serveWithRanges(request, env);
		if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
		if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

		if (pathname.startsWith('/api/sync/')) {
			return handleSync(request, env, pathname.slice('/api/sync/'.length));
		}
		if (pathname === '/api/share') {
			if (request.method !== 'POST') return respond('Method not allowed', 405, { Allow: 'POST, OPTIONS' });
			return createShare(request, env);
		}
		if (pathname.startsWith('/api/share/')) {
			if (request.method !== 'GET') return respond('Method not allowed', 405, { Allow: 'GET, OPTIONS' });
			return readShare(env, pathname.slice('/api/share/'.length));
		}
		return respond('Not found', 404);
	},
};
