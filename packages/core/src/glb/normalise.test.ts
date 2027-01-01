import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { readGltf, writeGlbBytes, type GltfJson } from './gltfJson';
import { normaliseGlb, type NormaliseOptions } from './normalise';

function asset() {
	const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshStandardMaterial());
	mesh.name = 'Body';
	mesh.position.set(3, 5, -1);
	const root = new THREE.Group();
	root.add(mesh);
	const clip = new THREE.AnimationClip('Bob', 1, [
		new THREE.NumberKeyframeTrack('Body.position[y]', [0, 1], [5, 5.2])
	]);
	return { scene: root, animations: [clip] };
}

async function normalise(opts: NormaliseOptions) {
	const { scene, animations } = asset();
	const glb = await new GLTFExporter().parseAsync(scene, { binary: true, animations });
	const bytes = new Uint8Array(glb as ArrayBuffer);
	return { bytes, out: normaliseGlb(THREE, await reload(bytes), bytes, opts) };
}

/** Normalise a file with this JSON; the scene measured is always the same. */
function edit(json: GltfJson, opts: NormaliseOptions): GltfJson {
	const bytes = writeGlbBytes({ json, rest: new Uint8Array() });
	const out = normaliseGlb(THREE, asset(), bytes, opts);
	if ('error' in out) throw new Error(out.error);
	return readGltf(out.bytes)!.json;
}

async function reload(bytes: Uint8Array) {
	const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
	return new GLTFLoader().parseAsync(buf as ArrayBuffer, '');
}

describe('normaliseGlb', () => {
	it('scales to a height, grounds and centres, and keeps clips', async () => {
		const { out } = await normalise({ height: 1, ground: true });
		if ('error' in out) throw new Error(out.error);
		expect(out.before.size.map((n) => +n.toFixed(3))).toEqual([1, 2, 1]);
		expect(out.before.min[1]).toBeCloseTo(4);
		expect(out.after.size[1]).toBeCloseTo(1);
		expect(out.after.min[1]).toBeCloseTo(0);
		expect((out.after.min[0] + out.after.max[0]) / 2).toBeCloseTo(0);
		expect((out.after.min[2] + out.after.max[2]) / 2).toBeCloseTo(0);

		const back = await reload(out.bytes);
		const box = new THREE.Box3().setFromObject(back.scene);
		expect(box.min.y).toBeCloseTo(0);
		expect(box.max.y).toBeCloseTo(1);
		expect(back.animations.map((a) => a.name)).toEqual(['Bob']);
	});

	it('grounds without scaling when only ground is given', async () => {
		const { out } = await normalise({ ground: true });
		if ('error' in out) throw new Error(out.error);
		expect(out.after.size[1]).toBeCloseTo(2);
		expect(out.after.min[1]).toBeCloseTo(0);
	});

	it('refuses a height that is not a positive number', async () => {
		expect((await normalise({ height: 0 })).out).toEqual({
			error: 'height must be a number of metres above 0.'
		});
	});

	it('copies everything but the JSON byte for byte, and leaves the loaded scene alone', async () => {
		const { bytes, out } = await normalise({ height: 1, ground: true, name: 'Crate' });
		if ('error' in out) throw new Error(out.error);
		const rest = readGltf(bytes)!.rest;
		expect(rest.length).toBeGreaterThan(0);
		expect([...readGltf(out.bytes)!.rest]).toEqual([...rest]);
	});

	it('keeps what it does not know, and a node that is in two scenes a root of both', () => {
		const json = {
			scene: 1,
			scenes: [{ nodes: [0, 1] }, { nodes: [1] }],
			nodes: [{ name: 'Lamp' }, { name: 'Body' }],
			extensionsUsed: ['EXT_texture_webp']
		};
		const out = edit(json, { ground: true });
		expect(out).toMatchObject({ extensionsUsed: ['EXT_texture_webp'] });
		expect(out.scenes).toEqual([{ nodes: [0, 2] }, { nodes: [2] }]);
		expect(out.nodes?.[2]).toMatchObject({ name: 'Asset', children: [1] });
	});

	it('names a lone mesh, its node and its material, without moving them', () => {
		const json = { scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{}], materials: [{}] };
		expect(edit(json, { name: 'Goblin' })).toEqual({
			scenes: [{ nodes: [0] }],
			nodes: [{ mesh: 0, name: 'Goblin' }],
			meshes: [{ name: 'Goblin' }],
			materials: [{ name: 'Goblin_mat' }]
		});
	});

	it('numbers several, and keeps the names already there', () => {
		const json = {
			nodes: [{ mesh: 0 }, { mesh: 1, name: 'Lid' }, { mesh: 2 }, { mesh: 3 }],
			meshes: [{ name: 'Barrel_1' }, {}, {}, {}],
			materials: [{ name: 'Wood' }]
		};
		const out = edit(json, { name: 'Barrel' });
		expect(out.nodes?.map((n) => n.name)).toEqual([undefined, 'Lid', 'Barrel_2', 'Barrel_3']);
		expect(out.meshes?.map((n) => n.name)).toEqual(['Barrel_1', undefined, 'Barrel_2', 'Barrel_3']);
		expect(out.materials).toEqual([{ name: 'Wood' }]);
	});
});
