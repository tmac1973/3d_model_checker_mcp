/**
 * Clips put into a glTF file by editing its JSON and adding their keys after
 * its bytes, so the meshes and textures stay as they are (`gltfJson.ts`).
 */
import type { AnimationClip, Object3D } from 'three';
import { appendBytes, packBuffers, readGltf, writeGlbBytes, type GltfNode } from './gltfJson.ts';
import { disposeTree, loadGlb } from './load.ts';

const PATHS: Record<string, { path: string; size: number }> = {
	position: { path: 'translation', size: 3 },
	quaternion: { path: 'rotation', size: 4 },
	scale: { path: 'scale', size: 3 }
};
const FLOAT = 5126;

/** A clip can't move a node placed by a matrix: place it by the same position, turn and scale. */
function withoutMatrix(node: GltfNode | undefined, loaded: Object3D): void {
	if (!node?.matrix) return;
	delete node.matrix;
	node.translation = loaded.position.toArray();
	node.rotation = loaded.quaternion.toArray();
	node.scale = loaded.scale.toArray();
}

export interface AddedClips {
	bytes: Uint8Array;
	/** Tracks a glTF can't hold, or whose node the file doesn't have. */
	dropped: string[];
}

/** `bytes` with `clips` (as `AnimationClip.toJSON` writes them) added, as a GLB. */
export async function addClips(
	bytes: Uint8Array,
	clips: unknown[]
): Promise<AddedClips | { error: string }> {
	const source = readGltf(bytes);
	if (!source) return { error: 'The GLB could not be read.' };
	const loaded = await loadGlb(bytes);
	if ('error' in loaded) return loaded;
	const { THREE, gltf } = loaded;
	const file = packBuffers(source);
	const { json } = file;
	const dropped: string[] = [];
	const parts: Uint8Array[] = [];
	let length = 0;
	const views = (json.bufferViews ??= []);
	const accessors = (json.accessors ??= []);
	const accessor = (values: ArrayLike<number>, size: number, bounds = false): number => {
		const data = Float32Array.from(values);
		views.push({ buffer: 0, byteOffset: length, byteLength: data.byteLength });
		parts.push(new Uint8Array(data.buffer));
		length += data.byteLength;
		accessors.push({
			bufferView: views.length - 1,
			componentType: FLOAT,
			count: data.length / size,
			type: size === 1 ? 'SCALAR' : `VEC${size}`,
			...(bounds ? { min: [data[0]], max: [data[data.length - 1]] } : {})
		});
		return accessors.length - 1;
	};
	const firstView = views.length;
	for (const raw of clips) {
		const clip: AnimationClip = THREE.AnimationClip.parse(raw as never);
		const channels: unknown[] = [];
		const samplers: unknown[] = [];
		for (const track of clip.tracks) {
			const at = THREE.PropertyBinding.parseTrackName(track.name);
			const node = at.objectName === 'bones' ? at.objectIndex : at.nodeName;
			const object = THREE.PropertyBinding.findNode(gltf.scene, node) as Object3D | undefined;
			const index = object && gltf.nodeOf?.(object);
			const to = PATHS[at.propertyName];
			if (index === undefined || index === null || !to) {
				dropped.push(track.name);
				continue;
			}
			withoutMatrix(json.nodes?.[index], object!);
			const stepped = track.getInterpolation() === THREE.InterpolateDiscrete;
			samplers.push({
				input: accessor(track.times, 1, true),
				output: accessor(track.values, to.size),
				interpolation: stepped ? 'STEP' : 'LINEAR'
			});
			channels.push({ sampler: samplers.length - 1, target: { node: index, path: to.path } });
		}
		if (channels.length) (json.animations ??= []).push({ name: clip.name, channels, samplers });
	}
	disposeTree(gltf.scene);
	if (!parts.length) return { bytes, dropped };
	const added = appendBytes(file, parts);
	if (!added) return { error: 'The file keeps its data outside itself, so clips cannot be added.' };
	for (const v of views.slice(firstView)) v.byteOffset! += added.start;
	return { bytes: writeGlbBytes(added.file), dropped };
}
