/**
 * Small rigs the motion tests share: a rigid pivot rig and a two-bone skinned
 * leg, each with clips built from plain keyframes. Test code only.
 */
import * as THREE from 'three';
import type { LoadedGlb } from './load.ts';

export function box(
	name: string,
	size: [number, number, number],
	at: [number, number, number] = [0, 0, 0]
) {
	const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial());
	mesh.name = name;
	mesh.position.set(...at);
	return mesh;
}

/** A quaternion track turning `node` about `axis` through `degrees`, keyed at `times`. */
export function turn(
	node: string,
	axis: [number, number, number],
	times: number[],
	degrees: number[]
) {
	const q = new THREE.Quaternion();
	const a = new THREE.Vector3(...axis).normalize();
	const values = degrees.flatMap((d) => q.setFromAxisAngle(a, (d * Math.PI) / 180).toArray());
	return new THREE.QuaternionKeyframeTrack(`${node}.quaternion`, times, values);
}

export function move(node: string, times: number[], points: [number, number, number][]) {
	return new THREE.VectorKeyframeTrack(`${node}.position`, times, points.flat());
}

export function clip(name: string, duration: number, ...tracks: THREE.KeyframeTrack[]) {
	return new THREE.AnimationClip(name, duration, tracks);
}

/** A body on the floor and an arm hanging off a shoulder pivot. */
export function pivotRig(): THREE.Group {
	const root = new THREE.Group();
	const body = box('Body', [0.4, 1, 0.4], [0, 0.5, 0]);
	const shoulder = new THREE.Object3D();
	shoulder.name = 'Shoulder';
	shoulder.position.set(0.2, 0.9, 0);
	const arm = box('Arm', [0.5, 0.1, 0.1], [0.25, 0, 0]);
	shoulder.add(arm);
	root.add(body, shoulder);
	root.updateMatrixWorld(true);
	return root;
}

/** A 2 m cylinder standing on the floor, skinned to Thigh (bottom half) and Shin (top half). */
export function skinnedLeg(): { root: THREE.Group; mesh: THREE.SkinnedMesh } {
	const geo = new THREE.CylinderGeometry(0.1, 0.1, 2, 8, 8);
	geo.translate(0, 1, 0);
	const pos = geo.getAttribute('position');
	const index: number[] = [];
	const weight: number[] = [];
	for (let i = 0; i < pos.count; i++) {
		index.push(pos.getY(i) > 1 ? 1 : 0, 0, 0, 0);
		weight.push(1, 0, 0, 0);
	}
	geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4));
	geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4));
	const thigh = new THREE.Bone();
	thigh.name = 'Thigh';
	const shin = new THREE.Bone();
	shin.name = 'Shin';
	shin.position.y = 1;
	const foot = new THREE.Bone();
	foot.name = 'Foot';
	foot.position.y = 1;
	thigh.add(shin);
	shin.add(foot);
	const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial());
	mesh.name = 'Leg';
	mesh.add(thigh);
	mesh.bind(new THREE.Skeleton([thigh, shin, foot]));
	const root = new THREE.Group();
	root.add(mesh);
	root.updateMatrixWorld(true);
	return { root, mesh };
}

/** A human-like skeleton with `fingers` bones on the left hand, and a small box of skin on each bone. */
export function fingeredFigure(fingers: number): { root: THREE.Group } {
	const layout: [string, string | null, [number, number, number]][] = [
		['Hips', null, [0, 1, 0]],
		['Chest', 'Hips', [0, 0.4, 0]],
		...(['Left', 'Right'] as const).flatMap((s): [string, string, [number, number, number]][] => {
			const x = s === 'Left' ? 1 : -1;
			return [
				[`${s}UpperArm`, 'Chest', [0.2 * x, 0, 0]],
				[`${s}LowerArm`, `${s}UpperArm`, [0, -0.3, 0]],
				[`${s}UpperLeg`, 'Hips', [0.1 * x, -0.1, 0]],
				[`${s}LowerLeg`, `${s}UpperLeg`, [0, -0.4, 0]]
			];
		}),
		...Array.from({ length: fingers }, (_, i): [string, string, [number, number, number]] => [
			`bone_${i}`,
			'LeftLowerArm',
			[0.01 * i, -0.3, 0]
		])
	];
	const bones = new Map(layout.map(([name]) => [name, new THREE.Bone()]));
	const root = new THREE.Group();
	for (const [name, parent, at] of layout) {
		const bone = bones.get(name)!;
		bone.name = name;
		bone.position.set(...at);
		(parent ? bones.get(parent)! : root).add(bone);
	}
	root.updateMatrixWorld(true);
	const points: number[] = [];
	const index: number[] = [];
	const weight: number[] = [];
	[...bones.values()].forEach((bone, b) => {
		const c = bone.getWorldPosition(new THREE.Vector3());
		const skin = new THREE.BoxGeometry(0.02, 0.02, 0.02).toNonIndexed().getAttribute('position');
		for (let i = 0; i < skin.count; i++) {
			points.push(c.x + skin.getX(i), c.y + skin.getY(i), c.z + skin.getZ(i));
			index.push(b, 0, 0, 0);
			weight.push(1, 0, 0, 0);
		}
	});
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
	geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4));
	geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4));
	const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
	mesh.name = 'Figure';
	root.add(mesh);
	mesh.bind(new THREE.Skeleton([...bones.values()]));
	return { root };
}

export const gltf = (scene: THREE.Object3D, animations: THREE.AnimationClip[]): LoadedGlb => ({
	scene,
	animations
});
