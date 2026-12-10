// Byte-range responses for static media. Workers static assets always answer 200
// with the whole file, and Safari refuses to play <video> unless the server
// answers Range requests with 206. This serves the asset through the Worker and
// streams only the requested slice, never buffering the file. The binding does
// not expose Content-Length either, so total sizes come from media-sizes.json,
// which the Vite build writes next to the files it measures.

const RANGE_PATTERN = /^bytes=(\d*)-(\d*)$/;

let sizesPromise = null;

function mediaSizes(request, env) {
	sizesPromise ??= env.ASSETS.fetch(new URL('/media-sizes.json', request.url)).then((res) => {
		if (!res.ok) throw new Error(`media-sizes.json: ${res.status}`);
		return res.json();
	});
	// A failed read is retried on the next request instead of being cached.
	return sizesPromise.catch((err) => {
		sizesPromise = null;
		throw err;
	});
}

// Returns { start, end } (inclusive), 'unsatisfiable', or null for a header we
// do not handle (multiple ranges, other units), which gets the full file.
export function parseRange(header, size) {
	const match = RANGE_PATTERN.exec(header.trim());
	if (!match) return null;
	const [, first, last] = match;
	if (first === '' && last === '') return null;
	let start;
	let end;
	if (first === '') {
		const suffix = Number(last);
		if (suffix === 0) return 'unsatisfiable';
		start = Math.max(size - suffix, 0);
		end = size - 1;
	} else {
		start = Number(first);
		end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
	}
	if (start >= size || start > end) return 'unsatisfiable';
	return { start, end };
}

function sliceBody(body, start, end, length) {
	let offset = 0;
	const slicer = new TransformStream({
		transform(chunk, controller) {
			const chunkStart = offset;
			offset += chunk.byteLength;
			const from = Math.max(start, chunkStart);
			const to = Math.min(end + 1, offset);
			if (from < to) controller.enqueue(chunk.subarray(from - chunkStart, to - chunkStart));
			if (offset > end) controller.terminate();
		},
	});
	// Terminating early cancels the upstream read; that rejection is expected.
	body.pipeTo(slicer.writable).catch(() => {});
	const sized = new FixedLengthStream(length);
	slicer.readable.pipeTo(sized.writable).catch(() => {});
	return sized.readable;
}

export async function serveWithRanges(request, env) {
	const range = request.headers.get('Range');
	const headers = new Headers(request.headers);
	headers.delete('Range');
	const asset = await env.ASSETS.fetch(new Request(request.url, { method: request.method, headers }));

	const responseHeaders = new Headers(asset.headers);
	responseHeaders.set('Accept-Ranges', 'bytes');
	const declared = Number(asset.headers.get('Content-Length'));
	let size = declared;
	if (!(declared > 0) && range) {
		// Without a known size the full file is still a correct answer to a Range request.
		size = await mediaSizes(request, env)
			.then((sizes) => sizes[new URL(request.url).pathname])
			.catch((err) => console.error('Byte ranges unavailable, serving the full file:', err));
	}
	const ifRange = request.headers.get('If-Range');
	const rangeApplies =
		range &&
		request.method === 'GET' &&
		asset.status === 200 &&
		Number.isFinite(size) &&
		size > 0 &&
		(!ifRange || ifRange === asset.headers.get('ETag'));

	if (!rangeApplies) {
		return new Response(asset.body, { status: asset.status, headers: responseHeaders });
	}

	const parsed = parseRange(range, size);
	if (parsed === null) return new Response(asset.body, { status: 200, headers: responseHeaders });
	if (parsed === 'unsatisfiable') {
		await asset.body.cancel();
		responseHeaders.delete('Content-Length');
		responseHeaders.set('Content-Range', `bytes */${size}`);
		return new Response(null, { status: 416, headers: responseHeaders });
	}

	const { start, end } = parsed;
	const length = end - start + 1;
	responseHeaders.set('Content-Range', `bytes ${start}-${end}/${size}`);
	responseHeaders.set('Content-Length', String(length));
	return new Response(sliceBody(asset.body, start, end, length), { status: 206, headers: responseHeaders });
}
