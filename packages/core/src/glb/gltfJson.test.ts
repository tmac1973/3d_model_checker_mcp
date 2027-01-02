import { describe, expect, it } from 'vitest';
import {
	appendBytes,
	imageBytes,
	packBuffers,
	readGltf,
	withoutLooks,
	writeGlbBytes
} from './gltfJson';

const enc = (json: unknown) => new TextEncoder().encode(JSON.stringify(json));

/** A .gltf whose buffer (5 bytes) and image (3 bytes) are data URIs. */
const inline = () => ({
	buffers: [
		{ uri: 'data:application/octet-stream;base64,AQIDBAU=', byteLength: 5 },
		{ uri: 'data:;base64,CQk=', byteLength: 2 }
	],
	bufferViews: [
		{ buffer: 0, byteOffset: 1, byteLength: 4 },
		{ buffer: 1, byteLength: 2 }
	],
	images: [{ uri: 'data:image/png;base64,BwgJ' }]
});

describe('readGltf and writeGlbBytes', () => {
	it('give back the JSON and the same bytes after it, whatever the JSON needs as padding', () => {
		const rest = new Uint8Array([4, 0, 0, 0, 0x42, 0x49, 0x4e, 0, 1, 2, 3, 4]);
		for (const name of ['a', 'ab', 'abc', 'é']) {
			const json = { nodes: [{ name }] };
			const glb = writeGlbBytes({ json, rest });
			expect(glb.length % 4).toBe(0);
			expect(new DataView(glb.buffer).getUint32(8, true)).toBe(glb.length);
			const back = readGltf(glb)!;
			expect(back.json).toEqual(json);
			expect([...back.rest]).toEqual([...rest]);
		}
	});

	it('read nothing from bytes that are neither kind', () => {
		expect(readGltf(new Uint8Array([1, 2, 3]))).toBeNull();
		const cut = writeGlbBytes({ json: { nodes: [{}] }, rest: new Uint8Array() }).slice(0, 24);
		expect(readGltf(cut)).toBeNull();
	});
});

describe('packBuffers', () => {
	it('moves a .gltf’s buffers and images into one binary chunk', () => {
		const { json, rest } = packBuffers(readGltf(enc(inline()))!);
		expect(json.buffers).toEqual([{ byteLength: 16 }]);
		expect(json.bufferViews).toEqual([
			{ buffer: 0, byteOffset: 1, byteLength: 4 },
			{ buffer: 0, byteOffset: 8, byteLength: 2 },
			{ buffer: 0, byteOffset: 12, byteLength: 3 }
		]);
		expect(json.images).toEqual([{ mimeType: 'image/png', bufferView: 2 }]);
		expect([...rest.subarray(8)]).toEqual([1, 2, 3, 4, 5, 0, 0, 0, 9, 9, 0, 0, 7, 8, 9, 0]);
	});

	it('leaves a file alone when a buffer is somewhere else', () => {
		const file = readGltf(enc({ buffers: [{ uri: 'a.bin', byteLength: 1 }] }))!;
		expect(packBuffers(file)).toBe(file);
	});
});

describe('imageBytes', () => {
	it('counts images held as data URIs and in the binary chunk alike', () => {
		const text = enc(inline());
		expect(imageBytes(text)).toEqual({ images: 1, bytes: 3 });
		expect(imageBytes(writeGlbBytes(packBuffers(readGltf(text)!)))).toEqual({
			images: 1,
			bytes: 3
		});
	});
});

describe('appendBytes', () => {
	it('puts bytes after the binary data, from a multiple of four', () => {
		const packed = packBuffers({ json: inline(), rest: new Uint8Array() });
		const before = packed.json.buffers![0].byteLength;
		const { file, start } = appendBytes(packed, [new Uint8Array([7, 7, 7, 7])])!;
		expect(start).toBe(before);
		expect(file.json.buffers).toEqual([{ byteLength: before + 4 }]);
		expect([...file.rest.slice(8 + start)]).toEqual([7, 7, 7, 7]);
		expect([...file.rest.slice(8, 8 + before)]).toEqual([...packed.rest.slice(8)]);
	});

	it('refuses a file whose data is somewhere else', () => {
		const json = { buffers: [{ uri: 'a.bin', byteLength: 4 }] };
		expect(appendBytes({ json, rest: new Uint8Array() }, [])).toBeNull();
	});
});

describe('withoutLooks', () => {
	it('drops materials and image bytes, and keeps the other data readable', () => {
		const json = {
			...inline(),
			materials: [{ name: 'Skin' }],
			meshes: [{ primitives: [{ material: 0 }] }]
		};
		const out = readGltf(withoutLooks(enc(json)))!;
		expect(out.json).not.toHaveProperty('images');
		expect(out.json).not.toHaveProperty('materials');
		expect(out.json.meshes).toEqual([{ primitives: [{}] }]);
		const views = out.json.bufferViews!;
		const data = (i: number) =>
			[...out.rest.slice(8 + views[i].byteOffset!)].slice(0, views[i].byteLength);
		expect(data(0)).toEqual([2, 3, 4, 5]);
		expect(data(1)).toEqual([9, 9]);
		expect(views[2].byteLength).toBe(0);
	});
});
