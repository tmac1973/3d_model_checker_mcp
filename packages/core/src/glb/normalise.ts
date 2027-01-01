/**
 * Scale a GLB to a height, stand it on the floor and name what has no name.
 * Off unless asked: a model passes `height`, `ground` or `name`. Only the
 * file's JSON changes: a new root node holds the scale and the position, and
 * the meshes, textures and clips are copied as they are.
 */
import type { Bounds, Vec3 } from './report.ts';
import type { LoadedGlb, Three } from './load.ts';
import { packBuffers, readGltf, writeGlbBytes, type GltfJson } from './gltfJson.ts';

export interface NormaliseOptions {
	/** Scale uniformly so the asset is this many metres tall. */
	height?: number;
	/** Feet on y = 0, centred on x and z. */
	ground?: boolean;
	/** The name for meshes and materials that have none. */
	name?: string;
}

/** What `name` was given to. */
export interface Named {
	meshes: string[];
	materials: string[];
}

export type NormaliseResult =
	{ bytes: Uint8Array; before: Bounds; after: Bounds; named: Named } | { error: string };

function boundsOf(THREE: Three, root: LoadedGlb['scene']): Bounds {
	root.updateMatrixWorld(true);
	const box = new THREE.Box3().setFromObject(root);
	const size = box.getSize(new THREE.Vector3());
	const v = (p: { x: number; y: number; z: number }): Vec3 => [p.x, p.y, p.z];
	return { min: v(box.min), max: v(box.max), size: v(size) };
}

/** Put the scene under a new node with this scale and position. */
function wrapScene(json: GltfJson, scale: number, translation: Vec3): void {
	const scenes = json.scenes ?? [];
	const children = scenes[json.scene ?? 0]?.nodes ?? [];
	const nodes = (json.nodes ??= []);
	const root = nodes.push({ name: 'Asset', children, scale: [scale, scale, scale], translation });
	const inside = new Set(children);
	// A node in another scene too has to stay a root there, so that scene shares the new one.
	for (const s of scenes) {
		if (s.nodes) s.nodes = [...new Set(s.nodes.map((n) => (inside.has(n) ? root - 1 : n)))];
	}
}

/**
 * Name the meshes and materials that have no name: `Goblin` and `Goblin_mat`,
 * or `Goblin_1`, `Goblin_2` when there are several. A name in use is skipped.
 */
function nameParts(json: GltfJson, name: string): Named {
	const { nodes = [], meshes = [], materials = [] } = json;
	const taken = new Set([...nodes, ...meshes, ...materials].map((x) => x.name));
	const give = (items: { name?: string }[], base: string): string[] => {
		const unnamed = items.filter((x) => !x.name);
		let n = 0;
		return unnamed.map((item) => {
			let next = unnamed.length === 1 ? base : `${base}_${++n}`;
			while (taken.has(next)) next = `${base}_${++n}`;
			taken.add(next);
			return (item.name = next);
		});
	};
	// A mesh whose node has a name shows under that one, in three.js and in engines.
	const shown = new Set(nodes.filter((x) => x.name).map((x) => x.mesh));
	const named = {
		meshes: give(
			meshes.filter((_, i) => !shown.has(i)),
			name
		),
		materials: give(materials, `${name}_mat`)
	};
	for (const node of nodes) {
		const mesh = node.mesh === undefined ? undefined : meshes[node.mesh];
		if (!node.name && mesh?.name && named.meshes.includes(mesh.name)) node.name = mesh.name;
	}
	return named;
}

/**
 * `bytes` normalised, as a GLB. `gltf` is the same file loaded, which is
 * measured and left alone: load the returned bytes to look at the result.
 */
export function normaliseGlb(
	THREE: Three,
	gltf: LoadedGlb,
	bytes: Uint8Array,
	opts: NormaliseOptions
): NormaliseResult {
	const { height, ground, name } = opts;
	if (height !== undefined && !(Number.isFinite(height) && height > 0)) {
		return { error: 'height must be a number of metres above 0.' };
	}
	const source = readGltf(bytes);
	if (!source) return { error: 'The GLB could not be read.' };
	const before = boundsOf(THREE, gltf.scene);
	if (height !== undefined && !(before.size[1] > 0)) {
		return { error: 'The asset has no height to scale.' };
	}
	const scale = height === undefined ? 1 : height / before.size[1];
	const { min, max, size } = before;
	const move: Vec3 = ground
		? [(-(min[0] + max[0]) / 2) * scale, -min[1] * scale, (-(min[2] + max[2]) / 2) * scale]
		: [0, 0, 0];
	const placed = (v: Vec3) => v.map((x, i) => x * scale + move[i]) as Vec3;
	const after = { min: placed(min), max: placed(max), size: size.map((x) => x * scale) as Vec3 };

	const file = packBuffers(source);
	const named = name ? nameParts(file.json, name) : { meshes: [], materials: [] };
	if (height !== undefined || ground) wrapScene(file.json, scale, move);
	return { bytes: writeGlbBytes(file), before, after, named };
}
