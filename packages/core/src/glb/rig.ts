/**
 * How a GLB moves: a skinned mesh bent by a skeleton's bones, or rigid parts
 * hung under nodes its clips turn and move. Shared by the clip checks and the
 * editor's model viewer.
 */
import type { AnimationClip, Bone, Object3D, SkinnedMesh } from 'three';
import type { Three } from './load.ts';
import { isSkinned, meshesOf } from './motionPose.ts';

export interface Rig {
	rig: 'skinned' | 'rigid';
	/** Skeleton bones, or for a rigid rig the animated nodes that aren't meshes. */
	bones: number;
}

/** The nodes the clips animate, by name. */
export function trackNodes(THREE: Three, animations: AnimationClip[]): Set<string> {
	const out = new Set<string>();
	for (const clip of animations) {
		for (const t of clip.tracks) out.add(THREE.PropertyBinding.parseTrackName(t.name).nodeName);
	}
	return out;
}

/** The bones `root`'s skinned meshes follow, or null when it has none. */
export function bonesOf(root: Object3D): Bone[] | null {
	const skinned = meshesOf(root).filter(isSkinned) as SkinnedMesh[];
	return skinned.length ? [...new Set(skinned.flatMap((m) => m.skeleton.bones))] : null;
}

/** More names than this are counted, not listed. */
const MAX_BONE_NAMES = 80;

/**
 * Bone names for a line of the report, as a module finds them (three.js drops
 * the colon of `mixamorig:Hips`). Numbered runs, which fingers are, are
 * shortened: `bone_10 … bone_21`.
 */
export function boneNameList(names: string[]): string {
	const out: string[] = [];
	const split = (name: string | undefined) => /^(.*?)(\d+)$/.exec(name ?? '');
	for (let i = 0; i < names.length; i++) {
		const first = split(names[i]);
		let last = i;
		while (first) {
			const next = split(names[last + 1]);
			if (next?.[1] !== first[1] || Number(next[2]) !== Number(first[2]) + last + 1 - i) break;
			last++;
		}
		if (last - i >= 2) {
			out.push(`${names[i]} … ${names[last]}`);
			i = last;
		} else out.push(names[i] || '(unnamed)');
	}
	const more = out.length - MAX_BONE_NAMES;
	return out.slice(0, MAX_BONE_NAMES).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** Skinned when any mesh is; otherwise rigid, counting the non-mesh nodes in `clipNodes`. */
export function rigOf(root: Object3D, clipNodes: Set<string>): Rig {
	const bones = bonesOf(root);
	if (bones) return { rig: 'skinned', bones: bones.length };
	let n = 0;
	root.traverse((o) => {
		if (!(o as { isMesh?: boolean }).isMesh && clipNodes.has(o.name)) n++;
	});
	return { rig: 'rigid', bones: n };
}
