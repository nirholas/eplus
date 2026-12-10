import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import viteCompression from 'vite-plugin-compression';
import path from 'path';
import fs from 'fs';

// Writes dist/media-sizes.json ({ "/peace.mp4": bytes }). The Cloudflare Worker
// needs each file's total size to answer byte-range requests, and the static
// assets binding does not expose Content-Length to Worker code.
function mediaSizes() {
	return {
		name: 'eplus-media-sizes',
		apply: 'build',
		writeBundle({ dir }) {
			const sizes = {};
			const walk = (folder) => {
				for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
					const full = path.join(folder, entry.name);
					if (entry.isDirectory()) walk(full);
					else if (/\.(mp4|webm|mp3|m4a|ogg)$/i.test(entry.name)) {
						sizes['/' + path.relative(dir, full).split(path.sep).join('/')] = fs.statSync(full).size;
					}
				}
			};
			walk(dir);
			fs.writeFileSync(path.join(dir, 'media-sizes.json'), JSON.stringify(sizes));
		},
	};
}

export default defineConfig(function () {
	const buildTimestamp = new Date();
	return {
		plugins: [
			svelte(),
			mediaSizes(),
			viteCompression({
				filter: /^(?!.*pdf\.worker\.min-[A-Z0-9]+\.mjs$).*\.(js|mjs|json|css|html)$/i,
			}),
		],
		resolve: {
			alias: {
				'$src': path.resolve(__dirname, './src'),
			}
		},
		define: {
			'import.meta.env.BUILD_TIMESTAMP': JSON.stringify(buildTimestamp.toLocaleString()),
		},
	};
});
