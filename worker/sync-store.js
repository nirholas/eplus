import { DurableObject } from 'cloudflare:workers';

// One SyncStore instance holds everything for one sync token. It is a port of
// sync/sync.go: same endpoints, same tombstone and "modified" semantics, but
// persisted in the Durable Object's SQLite storage instead of a JSON file.
//
// Every method body is synchronous SQL, so each call runs atomically: no other
// request for the same token can interleave with it.

const KINDS = { conversation: 'c', message: 'm' };

// URL path segment under /api/sync/ -> method name.
export const ACTIONS = {
	'check-client-missing': 'checkClientMissing',
	'get-items': 'getItems',
	'check-server-missing': 'checkServerMissing',
	'send-items': 'sendItems',
	'send-single-item': 'sendSingleItem',
	'delete-single-item': 'deleteSingleItem',
};

// sync.go rate-limited only the read endpoints (60 per minute per IP).
export const RATE_LIMITED_ACTIONS = new Set(['check-client-missing', 'get-items', 'check-server-missing']);

// SQLite caps a single TEXT value at 2 MB. Messages can carry inline images,
// so item JSON is split into chunks well under that, measured in UTF-16 code
// units (at most 3 UTF-8 bytes each, so 500k units stays under 1.5 MB).
const CHUNK_UNITS = 500_000;

export class SyncError extends Error {
	constructor(message, status = 400) {
		super(message);
		this.status = status;
	}
}

function isPlainObject(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function idList(value) {
	return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : [];
}

function itemMap(value, field) {
	if (value === undefined || value === null) return {};
	if (!isPlainObject(value)) throw new SyncError(`${field} must be an object`);
	for (const [id, item] of Object.entries(value)) {
		if (!isPlainObject(item)) throw new SyncError(`${field}.${id} must be an object`);
	}
	return value;
}

function splitChunks(text) {
	const chunks = [];
	let start = 0;
	while (start < text.length) {
		let end = Math.min(start + CHUNK_UNITS, text.length);
		// Never split a surrogate pair: SQLite would store a lone surrogate as U+FFFD.
		const last = text.charCodeAt(end - 1);
		if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
		chunks.push(text.slice(start, end));
		start = end;
	}
	return chunks.length ? chunks : [''];
}

export class SyncStore extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS items (
				kind TEXT NOT NULL,
				id TEXT NOT NULL,
				deleted INTEGER NOT NULL DEFAULT 0,
				modified INTEGER NOT NULL DEFAULT 0,
				deleted_at TEXT,
				PRIMARY KEY (kind, id)
			);
			CREATE TABLE IF NOT EXISTS chunks (
				kind TEXT NOT NULL,
				id TEXT NOT NULL,
				seq INTEGER NOT NULL,
				data TEXT NOT NULL,
				PRIMARY KEY (kind, id, seq)
			);
			CREATE TABLE IF NOT EXISTS meta (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			);
		`);
	}

	// Single RPC entry point. Errors do not keep custom fields across RPC, so
	// validation failures are turned into a status here, inside the object.
	handle(action, req) {
		const method = ACTIONS[action];
		if (!method) return { status: 404, body: `Unknown sync action: ${action}` };
		try {
			return { status: 200, body: this[method](req) };
		} catch (err) {
			if (err instanceof SyncError) return { status: err.status, body: err.message };
			throw err;
		}
	}

	#row(kind, id) {
		return this.sql
			.exec('SELECT deleted, modified, deleted_at FROM items WHERE kind = ? AND id = ?', kind, id)
			.toArray()[0];
	}

	#readData(kind, id) {
		const parts = this.sql
			.exec('SELECT data FROM chunks WHERE kind = ? AND id = ? ORDER BY seq', kind, id)
			.toArray();
		return JSON.parse(parts.map((p) => p.data).join(''));
	}

	#write(kind, id, item, { modified }) {
		const { modified: _dropped, ...data } = item;
		const deleted = data.deleted === true;
		const deletedAt = deleted && data.deletedAt !== undefined ? JSON.stringify(data.deletedAt) : null;
		this.sql.exec('DELETE FROM chunks WHERE kind = ? AND id = ?', kind, id);
		splitChunks(JSON.stringify(data)).forEach((chunk, seq) => {
			this.sql.exec('INSERT INTO chunks (kind, id, seq, data) VALUES (?, ?, ?, ?)', kind, id, seq, chunk);
		});
		this.sql.exec(
			`INSERT INTO items (kind, id, deleted, modified, deleted_at) VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT (kind, id) DO UPDATE SET
			   deleted = excluded.deleted, modified = excluded.modified, deleted_at = excluded.deleted_at`,
			kind,
			id,
			deleted ? 1 : 0,
			modified ? 1 : 0,
			deletedAt
		);
	}

	#tombstone(kind, id) {
		this.#write(kind, id, { id, deleted: true, deletedAt: Math.floor(Date.now() / 1000) }, { modified: false });
	}

	#apiKeys() {
		const row = this.sql.exec("SELECT value FROM meta WHERE key = 'apiKeys'").toArray()[0];
		return row ? JSON.parse(row.value) : {};
	}

	// Items the client lacks: every tombstone, every modified item, and every
	// item whose id the client did not list.
	checkClientMissing(req) {
		const known = { c: new Set(idList(req.conversationIds)), m: new Set(idList(req.messageIds)) };
		const missing = { c: [], m: [] };
		for (const row of this.sql.exec('SELECT kind, id, deleted, modified FROM items')) {
			if (row.deleted || row.modified || !known[row.kind].has(row.id)) missing[row.kind].push(row.id);
		}
		return { missingConversationIds: missing.c, missingMessageIds: missing.m };
	}

	getItems(req) {
		const collect = (kind, ids) => {
			const out = {};
			for (const id of idList(ids)) {
				const row = this.#row(kind, id);
				if (!row) continue;
				out[id] = row.deleted
					? {
							id,
							deleted: true,
							deletedAt: row.deleted_at === null ? null : JSON.parse(row.deleted_at),
						}
					: this.#readData(kind, id);
			}
			return out;
		};
		return {
			conversations: collect(KINDS.conversation, req.conversationIds),
			messages: collect(KINDS.message, req.messageIds),
			apiKeys: this.#apiKeys(),
		};
	}

	// Ids the client has that the server has never seen (tombstones count as seen).
	checkServerMissing(req) {
		const absent = (kind, ids) => idList(ids).filter((id) => !this.#row(kind, id));
		return {
			missingConversationIds: absent(KINDS.conversation, req.conversationIds),
			missingMessageIds: absent(KINDS.message, req.messageIds),
		};
	}

	sendItems(req) {
		const conversations = itemMap(req.conversations, 'conversations');
		const messages = itemMap(req.messages, 'messages');
		this.ctx.storage.transactionSync(() => {
			for (const [kind, items] of [
				[KINDS.conversation, conversations],
				[KINDS.message, messages],
			]) {
				for (const [id, item] of Object.entries(items)) {
					if (this.#row(kind, id)?.deleted) continue; // never resurrect a tombstone
					this.#write(kind, id, item, { modified: item.modified === true });
				}
			}
		});
		return { success: true };
	}

	sendSingleItem(req) {
		const { conversation, message, apiKeys } = req;
		const hasKeys = isPlainObject(apiKeys) && Object.keys(apiKeys).length > 0;
		if (conversation == null && message == null && !hasKeys) {
			throw new SyncError('Either conversation, message, or apiKeys must be provided');
		}
		for (const [item, label] of [
			[conversation, 'Conversation'],
			[message, 'Message'],
		]) {
			if (item == null) continue;
			if (!isPlainObject(item)) throw new SyncError(`${label} must be an object`);
			if (typeof item.id !== 'string' || item.id === '') throw new SyncError(`${label} ID is required`);
		}
		if (hasKeys && !Object.values(apiKeys).every((v) => typeof v === 'string')) {
			throw new SyncError('apiKeys values must be strings');
		}

		this.ctx.storage.transactionSync(() => {
			for (const [kind, item] of [
				[KINDS.conversation, conversation],
				[KINDS.message, message],
			]) {
				if (item == null) continue;
				const existing = this.#row(kind, item.id);
				// A tombstoned id ends the request successfully without further writes, as sync.go does.
				if (existing?.deleted) return;
				this.#write(kind, item.id, item, { modified: existing ? true : item.modified === true });
			}
			if (hasKeys) {
				this.sql.exec(
					"INSERT INTO meta (key, value) VALUES ('apiKeys', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
					JSON.stringify(apiKeys)
				);
			}
		});
		return { success: true };
	}

	deleteSingleItem(req) {
		const conversationId = typeof req.conversationId === 'string' ? req.conversationId : '';
		const messageId = typeof req.messageId === 'string' ? req.messageId : '';
		if (!conversationId && !messageId) {
			throw new SyncError('Either conversationId or messageId must be provided');
		}
		this.ctx.storage.transactionSync(() => {
			if (conversationId && this.#row(KINDS.conversation, conversationId)) {
				this.#tombstone(KINDS.conversation, conversationId);
			}
			if (messageId && this.#row(KINDS.message, messageId)) {
				this.#tombstone(KINDS.message, messageId);
			}
		});
		return { success: true };
	}
}
