/**
 * A .gltf whose buffers and images live in files beside it, as most exporters
 * write one: those files are read (inside the working folder only) and put in
 * as data URIs, so the page can load the whole model from one set of bytes.
 */
import { bytesToBase64 } from '../utils/base64.ts';
import { readBeside, type LoadIo } from './load.ts';
import { imageType } from './textures.ts';

/** The most a .gltf's own files may add up to. */
export const MAX_GLTF_FILES_BYTES = 64 * 1024 * 1024;

interface UriEntry {
	uri?: string;
	mimeType?: string;
}

interface GltfJson {
	buffers?: UriEntry[];
	images?: UriEntry[];
}

/** The type to give a file a .gltf points at, or why it can't be used. */
function typeOf(
	kind: 'buffer' | 'image',
	entry: UriEntry,
	uri: string
): string | { refused: string } {
	if (kind === 'buffer') return 'application/octet-stream';
	if (/\.(ktx2|dds|basis)$/i.test(uri) || entry.mimeType === 'image/ktx2') {
		return {
			refused: `The .gltf's image ${uri} is a compressed GPU texture, which the checker can't decode. Export its images as PNG, JPEG or WebP.`
		};
	}
	const type = imageType(uri) ?? entry.mimeType;
	return type ?? { refused: `The .gltf's image ${uri} is not a PNG, JPEG or WebP.` };
}

/**
 * The .gltf `bytes` at `path` with every buffer and image it points at put in
 * as data URIs; the same bytes when it points at none; or why it can't be.
 */
export async function inlineGltf(
	bytes: number[],
	path: string,
	io: LoadIo
): Promise<{ bytes: Uint8Array } | { refused: string }> {
	let json: GltfJson;
	try {
		json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes))) as GltfJson;
	} catch {
		return { bytes: new Uint8Array(bytes) }; // Not JSON: the loader says what's wrong.
	}
	const entries = [
		...(json.buffers ?? []).map((e) => ['buffer', e] as const),
		...(json.images ?? []).map((e) => ['image', e] as const)
	].filter(([, e]) => typeof e.uri === 'string' && !e.uri.startsWith('data:'));
	if (!entries.length) return { bytes: new Uint8Array(bytes) };
	let total = 0;
	for (const [kind, entry] of entries) {
		const uri = decodeURIComponent(entry.uri as string);
		const type = typeOf(kind, entry, uri);
		if (typeof type !== 'string') return type;
		const got = await readBeside(path, uri, io, `The .gltf's ${kind} ${uri}`);
		if ('refused' in got) return got;
		total += got.bytes.length;
		if (total > MAX_GLTF_FILES_BYTES) {
			const mb = MAX_GLTF_FILES_BYTES / 1024 / 1024;
			return { refused: `The .gltf's files come to over ${mb} MB.` };
		}
		entry.uri = `data:${type};base64,${bytesToBase64(new Uint8Array(got.bytes))}`;
	}
	return { bytes: new TextEncoder().encode(JSON.stringify(json)) };
}
