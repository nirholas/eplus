# Contributing to eplus

Thanks for helping. Small, focused changes land fastest.

## Ways to contribute

- **Report a bug** with the [bug form](https://github.com/nirholas/eplus/issues/new?template=bug.yml). Include what you ran, what you expected and the smallest reproduction you can.
- **Propose a feature** with the [feature form](https://github.com/nirholas/eplus/issues/new?template=feature.yml). Describe the problem first, then the change.
- **Ask a question or share what you built** in [Discussions](https://github.com/nirholas/eplus/discussions).
- **Fix something** with a pull request.

## Local setup

```bash
git clone https://github.com/nirholas/eplus.git
cd eplus
npm install
npm run dev        # client at http://localhost:5173
```

To work on the sync or share APIs, run `npm run dev:worker`: it builds the client and serves it with the Worker in `worker/` at http://localhost:8787, using local storage instead of Cloudflare's.

Before opening a pull request, run:

```bash
npm test
```

It builds the client and runs `tests/worker.test.js` against the real Worker in workerd. If you change the sync protocol, change `worker/sync-store.js`, `sync/sync.go` and `src/sync.js` together and add a test.

## Pull requests

- One change per pull request, with a test where the change is testable.
- Describe what changed and why in plain language.
- Do not add dependencies for something a few lines of code can do.
- Security-sensitive reports go through [SECURITY.md](SECURITY.md), not a public issue.

By contributing you agree that your work is licensed under the terms in this repository's LICENSE file.
