# eplus

eplus is a fast, light chat UI for Ollama, OpenRouter, OpenAI, Anthropic, Mistral and Groq. You bring your own API keys, they stay in your browser, and requests go straight from the browser to the provider.

**Use it now: https://eplus.nirholas.workers.dev** (no install, no account)

The source is public but not open source: the [LICENSE](LICENSE) reserves all rights, so ask the owner before reusing the code.

## Quick start

Open https://eplus.nirholas.workers.dev, open Settings, paste an API key for any provider (or point it at a local Ollama), pick a model and chat. To run the client yourself:

```bash
git clone https://github.com/nirholas/eplus && cd eplus
npm ci && npm run dev      # http://localhost:5173
```

## Features

- Providers: Ollama (local), OpenRouter (which exposes models from many providers), OpenAI, Anthropic, Mistral and Groq. Keys are stored locally in your browser.
- Tool use: write plain Go functions in `server/toolfns/toolfns.go`. The function comment is the description the model receives, so it knows when to call it. Use "Sync tools from server" in Settings, Tool calling, to refresh them.
- Multimodal input: upload, paste or share links to images.
- Image generation with DALL-E 3 (OpenAI).
- Multi-shot prompting, plus edit, delete and regenerate on any message.
- Pre-filled responses, where the provider supports them.
- Change model mid-conversation.
- Branching conversation history: step back to a previous response with the left and right arrows.
- Opt-in sync of chats and keys across devices, end-to-end encrypted. Use the hosted instance or deploy your own.
- Opt-in conversation sharing. Short conversations are encoded entirely in the link. Longer ones are stored on the instance you deploy (Cloudflare KV on the hosted one) so the link stays short. Nothing is shared unless you click Share.

## Privacy

- All your conversation history and keys are stored locally, in your browser, on your device.
- Requests to model providers go straight from your browser to the provider. No eplus server sits in between.
- Sync is opt-in. It only runs once you set a sync token and password in Settings. Conversations, messages and keys are encrypted in your browser (AES-256-GCM, key derived from the password) before upload, so the sync server only holds ciphertext plus the ids and deletion markers it needs to merge devices. The password never leaves your device.
- Sharing is opt-in, per conversation.

## Tool server (optional)

Tools need a small local server, because a browser tab cannot run your functions. The hosted app works without it. There is no prebuilt binary yet (the v0.1.0 release has no attached files), so build it from source. It needs Go:

```bash
cd server && go generate ./... && go build && ./server -password foobar
# Tool server running at http://localhost:8081
```

In the web UI, open Settings, Tool calling, enter `http://localhost:8081` and the password you chose, then click "Sync tools from server".

## Run the client with the sync and share APIs

`npm run dev` serves only the client. To run it together with the sync and share APIs exactly as they run in production, use `npm run dev:worker`. It builds the client and serves everything from a local Cloudflare Worker at http://localhost:8787, with local Durable Object and KV storage.

## Deploying to Cloudflare

The hosted instance is a single Cloudflare Worker (`wrangler.jsonc`, code in `worker/`):

| Piece | Cloudflare product | What it does |
|---|---|---|
| The chat client | Workers static assets | Serves the Vite build from `dist/`, with single-page-app fallback. |
| `/api/sync/*` | Durable Objects (SQLite) | Encrypted chat and key sync. One object per sync token, so each user's data is isolated and every write is atomic. A port of `sync/sync.go`. |
| `/api/share` | Workers KV | Stores long shared conversations behind a 12-character id. |
| Rate limits | Workers rate limiting | 60 sync reads and 10 new shares per minute per IP address. |

To deploy your own:

1. `npm ci`
2. Authenticate wrangler: `npx wrangler login`, or export `CLOUDFLARE_API_TOKEN` (a token with Workers Scripts, Workers KV Storage and Durable Objects edit permissions) and `CLOUDFLARE_ACCOUNT_ID`.
3. Create the share store and put its id in `wrangler.jsonc` under `kv_namespaces`:

   ```
   npx wrangler kv namespace create eplus-shares
   ```

4. Point the client at your deployment. The build defaults to the hosted origin; for your own Worker or custom domain set it at build time:

   ```
   VITE_HOSTED_ORIGIN=https://eplus.<your-subdomain>.workers.dev npm run deploy
   ```

   Without a custom origin, `npm run deploy` builds and deploys in one step.

5. Check it: `curl https://<your-worker>/health` answers `OK`.

`npm test` builds the client and runs `tests/worker.test.js` against the real Worker in workerd (the Cloudflare runtime), covering the static site, the full sync protocol, sharing, rate limits and video byte ranges.

The standalone Go sync server in `sync/` speaks the same protocol, so a self-hosted sync server keeps working: set its address under Settings -> Sync.

### API reference

All endpoints accept cross-origin requests. Every sync request is a JSON `POST` whose body carries the sync `token`.

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/sync/check-client-missing` | `token`, `conversationIds`, `messageIds` (what the client has) | Ids the client should fetch: unknown ones, modified ones and deletions. |
| `POST /api/sync/get-items` | `token`, `conversationIds`, `messageIds` | The items (deleted ones as `{ id, deleted, deletedAt }`) and the stored `apiKeys`. |
| `POST /api/sync/check-server-missing` | `token`, `conversationIds`, `messageIds` | Ids the server has never seen. |
| `POST /api/sync/send-items` | `token`, `conversations`, `messages` (maps of id to item) | `{ "success": true }`. Deleted items are never brought back. |
| `POST /api/sync/send-single-item` | `token` and one or more of `conversation`, `message`, `apiKeys` | `{ "success": true }`. An existing item is marked modified so other devices pick it up. |
| `POST /api/sync/delete-single-item` | `token`, `conversationId` and/or `messageId` | `{ "success": true }`. Leaves a deletion marker that syncs to other devices. |
| `POST /api/share` | The encoded conversation as plain text (up to 5 MiB) | `201 { "id": "..." }`. Open it as `/?sl=<id>`. |
| `GET /api/share/<id>` | | The encoded conversation, cached as immutable. |
| `GET /health` | | `OK` |

## FAQ

### What is eplus?

A browser chat UI for large language models. It talks to Ollama, OpenRouter, OpenAI, Anthropic, Mistral and Groq with API keys you supply, and keeps your chats and keys in your browser.

### Is eplus free, and do I need an account?

The hosted app at https://eplus.nirholas.workers.dev needs no account and no install. You pay your model providers directly for whatever API usage your keys incur. Ollama runs locally.

### Where are my API keys stored?

In your browser, on your device. Requests go from the browser straight to the provider, so no eplus server sees them. If you turn on sync, keys are uploaded only after being encrypted in the browser with AES-256-GCM under a key derived from your sync password.

### Can I use local models?

Yes. eplus probes Ollama at `http://localhost:11434` and lists its models.

### How does sync between devices work?

Set the same sync token and password in Settings on each device. Conversations, messages and keys are encrypted in the browser before upload, and the server stores only ciphertext plus ids and deletion markers. Anyone who learns your token can read or overwrite that ciphertext, so treat the token like a username and the password like a key. See [SECURITY.md](SECURITY.md).

### How do conversation links work?

Share creates a link. A short conversation is encoded entirely in the link. A longer one (up to 5 MiB) is stored in Workers KV under a random 12-character id and opened with `/?sl=<id>`. Shared conversations are not encrypted, and anyone with the link can read them.

### Can I add my own tools?

Yes. Add a Go function to `server/toolfns/toolfns.go`, run the tool server and sync tools from Settings. The function comment becomes the tool description the model sees. See [Tool server](#tool-server-optional).

### Can I self-host it?

Yes. The client, sync API and share API run as one Cloudflare Worker. See [Deploying to Cloudflare](#deploying-to-cloudflare). The standalone Go sync server in `sync/` speaks the same protocol, so you can also point Settings, Sync at your own server.

### Is it open source?

No. The source is public on GitHub, but the [LICENSE](LICENSE) reserves all rights.

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=nirholas/eplus&type=Date)](https://www.star-history.com/#nirholas/eplus&Date)

<!-- three.ws:growth -->
## Support the project

If eplus saves you time, **[star it on GitHub](https://github.com/nirholas/eplus)**. Stars are how other developers and AI agents find the repositories worth trusting, and they cost you one click.

Know someone who would use it? [Post on X](https://twitter.com/intent/tweet?text=eplus%3A%20Fast%2C%20light%2C%20open-source%20chat%20UI%20with%20bring-your-own%20API%20keys%20for%20Ollama%2C%20OpenRouter%2C%20OpenAI&url=https%3A%2F%2Fgithub.com%2Fnirholas%2Feplus) · [Share on Bluesky](https://bsky.app/intent/compose?text=eplus%3A%20Fast%2C%20light%2C%20open-source%20chat%20UI%20with%20bring-your-own%20API%20keys%20for%20Ollama%2C%20OpenRouter%2C%20OpenAI%20https%3A%2F%2Fgithub.com%2Fnirholas%2Feplus) · [Share on LinkedIn](https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Feplus) · [Submit to Hacker News](https://news.ycombinator.com/submitlink?u=https%3A%2F%2Fgithub.com%2Fnirholas%2Feplus&t=eplus%3A%20Fast%2C%20light%2C%20open-source%20chat%20UI%20with%20bring-your-own%20API%20keys%20for%20Ollama%2C%20OpenRouter%2C%20OpenAI) · [Share on Reddit](https://www.reddit.com/submit?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Feplus&title=eplus%3A%20Fast%2C%20light%2C%20open-source%20chat%20UI%20with%20bring-your-own%20API%20keys%20for%20Ollama%2C%20OpenRouter%2C%20OpenAI)

## Built for AI agents too

Coding agents and LLM tooling can read this repo directly: [AGENTS.md](./AGENTS.md), [llms.txt](./llms.txt), [llms-full.txt](./llms-full.txt). Point an agent at `https://github.com/nirholas/eplus` and it has the context it needs.

## More from the same author

- [All repositories by nirholas](https://github.com/nirholas/nirholas#readme): the full catalog, grouped by topic
- [three.ws](https://three.ws): the platform for 3D AI agents with Solana wallets, a skill marketplace and x402 payments
- Questions or ideas: [open an issue](https://github.com/nirholas/eplus/issues) or [start a discussion](https://github.com/nirholas/eplus/discussions)

## Contributors

[![Contributors](https://contrib.rocks/image?repo=nirholas/eplus)](https://github.com/nirholas/eplus/graphs/contributors)

<!-- /three.ws:growth -->

<!-- nirholas:watermark -->

---

<p align="center">
  Built by <a href="https://github.com/nirholas"><b>nirholas</b></a> · <a href="https://x.com/nichxbt">@nichxbt</a> · <a href="https://github.com/nirholas">github.com/nirholas</a>
</p>

<!-- /nirholas:watermark -->
