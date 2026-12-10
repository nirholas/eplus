# eplus

<!-- three.ws:badges -->
[![GitHub stars](https://img.shields.io/github/stars/nirholas/eplus?style=flat&logo=github)](https://github.com/nirholas/eplus/stargazers) [![Last commit](https://img.shields.io/github/last-commit/nirholas/eplus?style=flat)](https://github.com/nirholas/eplus/commits) [![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat)](https://github.com/nirholas/eplus/pulls) [![AI agent friendly](https://img.shields.io/badge/AI%20agents-AGENTS.md%20%2B%20llms.txt-6d5dfc?style=flat)](https://github.com/nirholas/eplus/blob/HEAD/AGENTS.md)
<!-- /three.ws:badges -->


### A fast, light, open chat UI

**Use it now: https://eplus.nirholas.workers.dev** (no install, no account; your keys never leave your browser)

### Key features:

- 🔌 Multiple providers, plug in your API keys (stored entirely locally) and you're good to go

  - Local models (through Ollama)
  - OpenRouter (which lets you use ALL models across many providers: OpenAI, Anthropic, OSS, 50+ others)
  - OpenAI
  - Anthropic
  - Mistral
  - Groq

- 🛠️ Tool use
  - Check out `server/toolfns/toolfns.go`. You only need to write functions. The function comment is the description the model receives, so it knows what to use. Click the `Sync` button in the web UI to refresh your tools.
- 🖼️ Multimodal input: upload, paste, or share links to images
- 🎨 Image generation using DALL-E 3
- 📝 Multi-shot prompting. Also edit, delete, regenerate messages, whatever. The world is your oyster
- ⚡ Pre-filled responses (where supported by provider)
- 🌐 Support for all available models across all providers
- 🔄 Change model mid-conversation
- 🔐 Sync chats and keys across devices, end-to-end encrypted. Use the hosted instance or deploy your own.
- 🔗 Conversation sharing. Short conversations are encoded entirely in the link. Longer ones are stored on the instance you deploy (Cloudflare KV on the hosted one) so the link stays short. Nothing is shared unless you click Share.
- 🌿 Branching conversation history (like the left-right ChatGPT arrows that you can click to go back to a previous response)

### Privacy:

- All your conversation history and keys are stored locally, in your browser, on your device.
- Requests to model providers go straight from your browser to the provider. No eplus server sits in between.
- Sync is opt-in. It only runs once you set a sync token and password in Settings. Conversations, messages and keys are encrypted in your browser (AES-256-GCM, key derived from the password) before upload, so the sync server only holds ciphertext plus the ids and deletion markers it needs to merge devices. The password never leaves your device.
- Sharing is opt-in, per conversation.

## How to install?

If you don't want to use tools, you don't need to install anything. Open the hosted instance at https://eplus.nirholas.workers.dev

If you want to use tools, proceed below.

## Single binary:

The eplus tool server is available prebuilt as a single binary. [Download prebuilt package from the releases page.](https://github.com/nirholas/eplus/releases)

Download the binary for your platform, then run it, which will start the tool server:

```
./eplus-darwin-amd64
Tool server running at http://localhost:8081
```

Go back to https://eplus.nirholas.workers.dev, head over to Settings -> Tool calling, and click the "Refresh tools" button. You should be good to go!

### Building client and server locally:

1. Clone the repository
2. Install and start the client: `npm i && npm run dev`. The client will be accessible at http://localhost:5173
3. Install and start the server: `cd server && go generate ./... && go build && ./server -password foobar`. The server will be accessible at http://localhost:8081. You can plug this into the server address in the chat UI along with the password you selected.

To run the client together with the sync and share APIs exactly as they run in production, use `npm run dev:worker` instead of step 2. It builds the client and serves everything from a local Cloudflare Worker at http://localhost:8787, with local Durable Object and KV storage.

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
