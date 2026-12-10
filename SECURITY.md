# Security Policy

## Reporting a vulnerability

Please do not open a public issue for a vulnerability.

Use GitHub's private reporting: https://github.com/nirholas/eplus/security/advisories/new

You will get an acknowledgement within 3 business days and a status update within 10. Fixes ship in the next release with credit to the reporter unless you prefer otherwise.

## Scope

In scope: this repository's code and its documented configuration, and the hosted instance at https://eplus.nirholas.workers.dev (the Cloudflare Worker in `worker/`). Out of scope: third-party services it talks to (model providers, Cloudflare itself), denial of service by volume, and findings that need a compromised machine or a leaked key.

## How the hosted instance handles data

- API keys and chat history live in your browser. Model requests go from your browser straight to the provider.
- Sync uploads conversations, messages and API keys only after you set a sync token and password. Each item is encrypted in the browser with AES-256-GCM under a key derived from the password (PBKDF2-SHA-256, 100,000 iterations). The server stores the ciphertext plus item ids and deletion markers, keyed by the sync token, in a Durable Object per token. Anyone who learns your token can read or overwrite that ciphertext, so treat the token like a username and the password like a key.
- Shared conversations are not encrypted. A short conversation is encoded in the link itself; a longer one is stored in Workers KV under a random 12-character id, and anyone with the link can read it. Only share what you are willing to publish.

## Supported versions

The latest release (or the default branch when there are no releases) receives fixes.

<!-- pq-crypto:start -->
## Cryptography and post-quantum readiness

Reviewed 2026-12-10 against NIST FIPS 203 (ML-KEM), FIPS 204 (ML-DSA) and FIPS 205 (SLH-DSA), NIST IR 8547 and NSA CNSA 2.0.

| Area | What this repository uses | Quantum status |
|---|---|---|
| Transport (Node.js) | TLS comes from the OpenSSL bundled with Node. Run it on Node 24 LTS, or Node 22.20 or later. | Node 22.20+ and 24.5+ bundle OpenSSL 3.5, which offers the hybrid X25519MLKEM768 key exchange (X25519 plus ML-KEM-768, FIPS 203) by default. Node 18 and 20 are end of life and bundle OpenSSL 3.0, which cannot negotiate it. |
| Transport (Go) | `crypto/tls` from the Go toolchain. `go.mod` declares Go 1.24. | Go 1.24 and later enable X25519MLKEM768 by default. |
| Keys and signatures | A scan with three.ws `pq-scan` finds no key exchange, signature or wallet key code in this repository. | Nothing to migrate beyond the transport above. |

Dates that apply: NIST IR 8547 (final, October 2026) deprecates quantum-vulnerable signatures and key establishment (RSA, ECDSA, EdDSA, ECDH) after 2030 and disallows them after 2035, and disallows 112-bit symmetric ciphers in 2030. CNSA 2.0 requires quantum-resistant algorithms in new US National Security System acquisitions from 2027-01-01. AES-256 and SHA-256 or stronger keep their security margin against quantum search.

Report a weakness in this section the same way as any other vulnerability. To re-run the scan: `node scripts/pq-scan.mjs <path-to-this-repo>` from [nirholas/three.ws](https://github.com/nirholas/three.ws).
<!-- pq-crypto:end -->
