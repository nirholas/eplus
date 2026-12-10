// The hosted eplus deployment (Cloudflare Worker, see wrangler.jsonc). It serves
// the client and the first-party sync and share APIs. Self-hosters can point a
// build at their own Worker with VITE_HOSTED_ORIGIN.
export const hostedOrigin = (import.meta.env.VITE_HOSTED_ORIGIN || 'https://eplus.nirholas.workers.dev').replace(
	/\/+$/,
	''
);
