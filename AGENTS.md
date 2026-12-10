# AGENTS.md

Operating notes for AI coding agents (Claude Code, Codex, Cursor, Copilot and others) working in this repository. Everything here is derived from the files actually in the tree, so trust it over guesses, and update it when the facts change.

## What this repository is

See `README.md` for the project description.

- Homepage (hosted instance): https://eplus.nirholas.workers.dev
- Source: https://github.com/nirholas/eplus
- Primary language: Svelte
- License: Other (see the LICENSE file)

## Repository layout

- `src/`: the Svelte 5 client. `src/main.js` mounts `App.svelte`; `src/hosted.js` holds the hosted origin used for sync, sharing and provider referer headers.
- `public/`: static files copied into the build. `public/.assetsignore` keeps build by-products out of the Cloudflare upload.
- `worker/`: the Cloudflare Worker that serves production. `index.js` routes requests, `sync-store.js` is the sync Durable Object (a port of `sync/sync.go`), `ranges.js` serves video byte ranges.
- `wrangler.jsonc`: Worker configuration (static assets, Durable Object, KV namespace, rate limits).
- `tests/`: `worker.test.js` runs the real Worker in workerd with `node:test`.
- `server/`: the Go tool server (runs locally on port 8081).
- `sync/`: the standalone Go sync server, same protocol as `/api/sync/*`.
- `vite.config.js`: client build; also writes `dist/media-sizes.json` for byte-range responses.

## Setup

```bash
npm install
```

## Commands

| Task | Command |
|---|---|
| dev (client only, Vite on :5173) | `npm run dev` |
| dev (client plus Worker APIs, :8787) | `npm run dev:worker` |
| build | `npm run build` |
| test (builds, then runs the Worker suite) | `npm test` |
| deploy to Cloudflare | `npm run deploy` |
| tool server | `cd server && go generate ./... && go build && ./server -password <pw>` |

Run `npm test` before you consider a change finished. If a command fails on code you did not touch, say so in your report instead of silently skipping it.

## Production

The hosted instance is the Cloudflare Worker named `eplus` on the `nirholas` workers.dev subdomain. Deploys need `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment (or `npx wrangler login`). Things to keep in mind:

- The sync protocol is shared by `worker/sync-store.js`, `sync/sync.go` and `src/sync.js`. Change all three together, and extend `tests/worker.test.js`.
- Workers static assets cap single files at 25 MiB and do not answer Range requests. Large media goes through `worker/ranges.js` and must be listed in `run_worker_first`.
- The IndexedDB database is named `eplusinous`. Do not rename it: that would orphan every user's local history.
- The client probes `http://localhost:8081` (tool server) and `http://localhost:11434` (Ollama) on startup by design; failed connections there are expected when neither is running.

## Conventions

- Commit messages follow Conventional Commits (`type(scope): summary`), matching the existing history.
- Read the surrounding code before adding to it, and match its naming, file organisation and error-handling style.
- Keep `README.md` accurate: if a change alters behaviour, commands or configuration, update the docs in the same commit.
- Do not leave TODO comments, stub functions, placeholder data or commented-out code behind. Finish what you start or leave it out.
- Small, focused commits with a subject line that describes the change, not the act of committing.

## Where to raise things

- Bugs and feature requests: https://github.com/nirholas/eplus/issues
- Questions and ideas: https://github.com/nirholas/eplus/discussions
- Security issues: report privately at https://github.com/nirholas/eplus/security/advisories/new, never in a public issue.
