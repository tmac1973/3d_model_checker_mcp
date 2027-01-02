/**
 * A glTF file as its JSON and the bytes that follow it, so the JSON can be
 * edited and everything else copied as it is. Exporting a loaded scene again
 * would redraw each texture through a canvas, which loses the colour of any
 * texel whose alpha is near zero, and would drop extensions three.js doesn't
 * know.
 */

interface Named {
	name?: string;
}

interface BufferView {
	buffer: number;
	byteOffset?: number;
	byteLength: number;
	extensions?: Record<string, { buffer?: number; byteOffset?: number } | undefined>;
}

export interface GltfNode extends Named {
	mesh?: number;
	children?: number[];
	matrix?: number[];
	scale?: number[];
	rotation?: number[];
	translation?: number[];
}

interface GltfMesh extends Named {
	primitives?: { material?: number }[];
}

/** The parts of a glTF's JSON read or changed here; the rest is kept. */
export interface GltfJson {
	scene?: number;
	scenes?: { nodes?: number[] }[];
	nodes?: GltfNode[];
	meshes?: GltfMesh[];
	materials?: Named[];
	textures?: unknown[];
	samplers?: unknown[];
	accessors?: unknown[];
	animations?: (Named & { channels: unknown[]; samplers: unknown[] })[];
	images?: { uri?: string; bufferView?: number; mimeType?: string }[];
	buffers?: { uri?: string; byteLength: number }[];
	bufferViews?: BufferView[];
}

export interface GltfFile {
	json: GltfJson;
	/** What follows the JSON chunk, headers included: the binary chunk, or nothing. */
	rest: Uint8Array;
}

const MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const DATA_URI = /^data:([^;,]*)[^,]*;base64,/;

const pad4 = (n: number) => (4 - (n % 4)) % 4;

/** A GLB's JSON and the rest of it, or a .gltf's JSON alone; null when it is neither. */
export function readGltf(bytes: Uint8Array): GltfFile | null {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const glb = bytes.length >= 20 && view.getUint32(0, true) === MAGIC;
	const end = glb ? 20 + view.getUint32(12, true) : bytes.length;
	if (glb && (view.getUint32(16, true) !== JSON_CHUNK || end > bytes.length)) return null;
	try {
		const text = new TextDecoder().decode(bytes.subarray(glb ? 20 : 0, end));
		return { json: JSON.parse(text) as GltfJson, rest: bytes.subarray(end) };
	} catch {
		return null;
	}
}

/** One chunk: its length, its type and its data, filled up to four bytes. */
function chunk(type: number, data: Uint8Array, fill: number): Uint8Array {
	const size = data.length + pad4(data.length);
	const out = new Uint8Array(8 + size).fill(fill);
	const view = new DataView(out.buffer);
	view.setUint32(0, size, true);
	view.setUint32(4, type, true);
	out.set(data, 8);
	return out;
}

/** The file as a GLB. */
export function writeGlbBytes({ json, rest }: GltfFile): Uint8Array {
	const head = chunk(JSON_CHUNK, new TextEncoder().encode(JSON.stringify(json)), 0x20);
	const out = new Uint8Array(12 + head.length + rest.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, MAGIC, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, out.length, true);
	out.set(head, 12);
	out.set(rest, 12 + head.length);
	return out;
}

/** The bytes of a base64 data URI, and its type; null for any other URI. */
function fromDataUri(uri: string | undefined): { bytes: Uint8Array; type: string } | null {
	const head = uri?.match(DATA_URI);
	if (!uri || !head) return null;
	const bytes = Uint8Array.from(atob(uri.slice(head[0].length)), (c) => c.charCodeAt(0));
	return { bytes, type: head[1] };
}

/**
 * A .gltf's buffers and images, held as data URIs, moved into one binary
 * chunk. The file as it is when it has a binary chunk, or a buffer that isn't
 * a data URI.
 */
export function packBuffers(file: GltfFile): GltfFile {
	const buffers = (file.json.buffers ?? []).map((b) => fromDataUri(b.uri));
	if (file.rest.length || buffers.some((b) => !b)) return file;
	const json = structuredClone(file.json);
	const parts: Uint8Array[] = [];
	let length = 0;
	const add = (bytes: Uint8Array): number => {
		const at = length;
		parts.push(bytes, new Uint8Array(pad4(bytes.length)));
		length += bytes.length + pad4(bytes.length);
		return at;
	};
	const starts = buffers.map((b) => add(b!.bytes));
	const views = (json.bufferViews ??= []);
	for (const v of views) {
		for (const at of [v, ...Object.values(v.extensions ?? {})]) {
			if (at?.buffer === undefined) continue;
			at.byteOffset = (at.byteOffset ?? 0) + starts[at.buffer];
			at.buffer = 0;
		}
	}
	for (const image of json.images ?? []) {
		const data = fromDataUri(image.uri);
		if (!data) continue;
		views.push({ buffer: 0, byteOffset: add(data.bytes), byteLength: data.bytes.length });
		image.mimeType = data.type || image.mimeType;
		image.bufferView = views.length - 1;
		delete image.uri;
	}
	if (!views.length) delete json.bufferViews;
	if (!length) return { json, rest: file.rest };
	json.buffers = [{ byteLength: length }];
	const bin = new Uint8Array(length);
	let at = 0;
	for (const p of parts) {
		bin.set(p, at);
		at += p.length;
	}
	return { json, rest: chunk(BIN_CHUNK, bin, 0) };
}

/** How many images a file holds and the bytes they take; null when it can't be read. */
export function imageBytes(bytes: Uint8Array): { images: number; bytes: number } | null {
	const json = readGltf(bytes)?.json;
	if (!json) return null;
	let total = 0;
	for (const { uri, bufferView } of json.images ?? []) {
		if (bufferView !== undefined) total += json.bufferViews?.[bufferView]?.byteLength ?? 0;
		else if (uri) total += Math.floor((uri.replace(DATA_URI, '').length * 3) / 4);
	}
	return { images: json.images?.length ?? 0, bytes: total };
}

/** A GLB's binary chunk's data; empty when it has none, null when `rest` isn't one. */
function binOf({ rest }: GltfFile): Uint8Array | null {
	if (!rest.length) return rest;
	const view = new DataView(rest.buffer, rest.byteOffset, rest.byteLength);
	if (rest.length < 8 || view.getUint32(4, true) !== BIN_CHUNK) return null;
	return rest.subarray(8, 8 + view.getUint32(0, true));
}

/**
 * The file with `parts` after its binary data, and where they start; null when
 * its first buffer isn't the binary chunk.
 */
export function appendBytes(
	file: GltfFile,
	parts: Uint8Array[]
): { file: GltfFile; start: number } | null {
	const bin = binOf(file);
	const buffers = file.json.buffers ?? [];
	if (!bin || buffers[0]?.uri !== undefined || (buffers.length > 0 && !bin.length)) return null;
	const start = bin.length + pad4(bin.length);
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, start));
	out.set(bin);
	let at = start;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	if (!out.length) return { file, start };
	const json = {
		...file.json,
		buffers: [{ ...buffers[0], byteLength: out.length }, ...buffers.slice(1)]
	};
	return { file: { json, rest: chunk(BIN_CHUNK, out, 0) }, start };
}

/**
 * The model's nodes, shapes and skeleton without its materials and images, for
 * an animation module to look at: much less to hand to its frame.
 */
export function withoutLooks(bytes: Uint8Array): Uint8Array {
	const read = readGltf(bytes);
	if (!read) return bytes;
	const file = packBuffers(read);
	const json = structuredClone(file.json);
	const images = new Set((json.images ?? []).map((i) => i.bufferView));
	delete json.materials;
	delete json.textures;
	delete json.samplers;
	delete json.images;
	for (const mesh of json.meshes ?? []) for (const p of mesh.primitives ?? []) delete p.material;
	const bin = binOf(file);
	const views = json.bufferViews ?? [];
	const plain = json.buffers?.length === 1 && views.every((v) => !v.extensions);
	if (!bin?.length || !plain) return writeGlbBytes({ json, rest: file.rest });
	const kept: Uint8Array[] = [];
	let length = 0;
	views.forEach((v, i) => {
		const from = v.byteOffset ?? 0;
		const size = images.has(i) ? 0 : v.byteLength;
		const data = new Uint8Array(size + pad4(size));
		data.set(bin.subarray(from, from + size));
		kept.push(data);
		v.byteOffset = length;
		v.byteLength = size;
		length += data.length;
	});
	const out = new Uint8Array(length);
	let at = 0;
	for (const k of kept) {
		out.set(k, at);
		at += k.length;
	}
	json.buffers = [{ byteLength: length }];
	return writeGlbBytes({ json, rest: chunk(BIN_CHUNK, out, 0) });
}
