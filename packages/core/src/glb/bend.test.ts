import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { bendLines, bendTest, boneRole, humanoidOf } from './bend.ts';
import { skinnedLeg, pivotRig } from './motionFixtures.ts';

type At = [name: string, parent: string | null, x: number, y: number];

const MIXAMO: At[] = [
	['mixamorigHips', null, 0, 1],
	['mixamorigSpine', 'mixamorigHips', 0, 1.2],
	['mixamorigHead', 'mixamorigSpine', 0, 1.6],
	['mixamorigLeftArm', 'mixamorigSpine', 0.2, 1.5],
	['mixamorigLeftForeArm', 'mixamorigLeftArm', 0.3, 1.2],
	['mixamorigLeftHand', 'mixamorigLeftForeArm', 0.4, 0.9],
	['mixamorigRightArm', 'mixamorigSpine', -0.2, 1.5],
	['mixamorigRightForeArm', 'mixamorigRightArm', -0.3, 1.2],
	['mixamorigRightHand', 'mixamorigRightForeArm', -0.4, 0.9],
	['mixamorigLeftUpLeg', 'mixamorigHips', 0.1, 0.95],
	['mixamorigLeftLeg', 'mixamorigLeftUpLeg', 0.1, 0.5],
	['mixamorigLeftFoot', 'mixamorigLeftLeg', 0.1, 0.05],
	['mixamorigRightUpLeg', 'mixamorigHips', -0.1, 0.95],
	['mixamorigRightLeg', 'mixamorigRightUpLeg', -0.1, 0.5],
	['mixamorigRightFoot', 'mixamorigRightLeg', -0.1, 0.05]
];

/**
 * A small triangle on every bone of `rig`, following it alone, and (with
 * `web`) one between the left hand and the hips.
 */
function figure(rig: At[], web = false) {
	const bones = new Map(rig.map(([name]) => [name, new THREE.Bone()]));
	const at = new Map(rig.map(([name, , x, y]) => [name, [x, y]]));
	const root = new THREE.Group();
	const pos: number[] = [];
	const index: number[] = [];
	const weight: number[] = [];
	const vertex = (bone: number, x: number, y: number, z: number) => {
		pos.push(x, y, z);
		index.push(bone, 0, 0, 0);
		weight.push(1, 0, 0, 0);
	};
	rig.forEach(([name, parent, x, y], i) => {
		const bone = bones.get(name)!;
		bone.name = name;
		const [px, py] = parent ? at.get(parent)! : [0, 0];
		bone.position.set(x - px, y - py, 0);
		(parent ? bones.get(parent)! : root).add(bone);
		vertex(i, x, y, 0);
		vertex(i, x + 0.02, y, 0);
		vertex(i, x, y, 0.02);
	});
	if (web) {
		const hand = rig.findIndex(([n]) => n === 'mixamorigLeftHand');
		vertex(hand, 0.12, 0.95, 0);
		vertex(0, 0.1, 0.95, 0);
		vertex(0, 0.1, 0.97, 0);
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4));
	geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4));
	const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial());
	root.add(mesh);
	root.updateMatrixWorld(true);
	mesh.bind(new THREE.Skeleton([...bones.values()]));
	return { root, bones, geo };
}

const where = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

describe('boneRole', () => {
	it.each([
		['mixamorigLeftForeArm', 'left', 'forearm'],
		['LeftLowerArm', 'left', 'lowerarm'],
		['upper_armL', 'left', 'upperarm'],
		['thigh_r', 'right', 'thigh'],
		['mixamorigSpine1', null, 'spine1'],
		['bone_12', null, 'bone12']
	])('reads %s', (name, side, part) => {
		expect(boneRole(name)).toEqual({ side, part });
	});
});

describe('bendTest', () => {
	it('puts a human-like skeleton in eight poses, by its own left and front, and back to rest', () => {
		const { root, bones } = figure(MIXAMO);
		expect(humanoidOf([...bones.values()])).not.toBeNull();
		const before = [...bones.values()].map((b) => b.quaternion.toArray());
		const seen: Record<string, THREE.Vector3[]> = {};
		const get = (n: string) => where(bones.get(`mixamorig${n}`)!);
		const run = bendTest(THREE, root, (pose) => {
			seen[pose.name] = [get('LeftHand'), get('RightHand'), get('LeftLeg'), get('LeftFoot')];
		})!;
		expect(run.report.skeleton).toBe('humanoid');
		expect(run.report.poses).toHaveLength(8);
		const [lh, rh] = seen['Arms raised'];
		expect(lh.x).toBeGreaterThan(0.5);
		expect(rh.x).toBeLessThan(-0.5);
		expect(lh.y).toBeGreaterThan(1.5);
		expect(seen['Elbows bent 90°'][0].z).toBeGreaterThan(0.25);
		expect(seen['Left knee bent 90°'][3].z).toBeLessThan(-0.4);
		const [, , knee, foot] = seen['Sitting'];
		expect(knee.z).toBeGreaterThan(0.4);
		expect(foot.y).toBeLessThan(knee.y - 0.4);
		[...bones.values()].forEach((b, i) => expect(b.quaternion.toArray()).toEqual(before[i]));
	});

	it('lowers the arms of a model that stands with them out', () => {
		const level: Record<string, At[2]> = {
			mixamorigLeftForeArm: 0.5,
			mixamorigLeftHand: 0.8,
			mixamorigRightForeArm: -0.5,
			mixamorigRightHand: -0.8
		};
		const tPose = MIXAMO.map(([n, p, x, y]): At =>
			n in level ? [n, p, level[n], 1.5] : [n, p, x, y]
		);
		const { root, bones } = figure(tPose);
		const hands: THREE.Vector3[] = [];
		const { report } = bendTest(THREE, root, (pose) => {
			if (pose.name !== 'Arms lowered') return;
			hands.push(where(bones.get('mixamorigLeftHand')!), where(bones.get('mixamorigRightHand')!));
		})!;
		expect(report.poses[0].name).toBe('Arms lowered');
		expect(report.poses.map((p) => p.name)).not.toContain('Arms raised');
		expect(report.poses).toHaveLength(8);
		expect(hands[0].y).toBeLessThan(1);
		expect(hands[0].x).toBeGreaterThan(0.2);
		expect(hands[1].x).toBeLessThan(-0.2);
	});

	it('finds skin that follows the wrong bone, and names the bones', () => {
		const clean = bendTest(THREE, figure(MIXAMO).root)!.report;
		expect(clean.poses.every((p) => p.stretched === 0)).toBe(true);
		expect(bendLines(clean).at(-1)).toMatch(/No edge stretches/);
		expect(bendLines(clean)[1]).toMatch(/^Bones: mixamorigHips, .*mixamorigRightFoot\.$/);

		const torn = bendTest(THREE, figure(MIXAMO, true).root)!.report;
		const raised = torn.poses.find((p) => p.name === 'Arms raised')!;
		expect(raised.stretched).toBe(2);
		expect([...raised.worst!.bones].sort()).toEqual(['mixamorigHips', 'mixamorigLeftHand']);
		expect(bendLines(torn).join('\n')).toMatch(/- Arms raised: 2 edges stretch/);
	});

	it('warns when left and right are swapped, and of vertices on no bone', () => {
		const swapped = MIXAMO.map(([n, p, x, y]): At => [n, p, -x, y]);
		const { root, geo } = figure(swapped);
		geo.getAttribute('skinWeight').setX(0, 0);
		const { warnings } = bendTest(THREE, root)!.report;
		expect(warnings[0]).toMatch(/^1 vertex follows no bone/);
		expect(warnings[1]).toMatch(/does not face \+z/);
	});

	it('turns the biggest joints of any other skeleton', () => {
		const { root, mesh } = skinnedLeg();
		const { report } = bendTest(THREE, root)!;
		expect(report.skeleton).toBe('other');
		expect(report.poses.map((p) => p.name)).toEqual(['Shin 40°']);
		expect(mesh.skeleton.bones[1].quaternion.w).toBe(1);
	});

	it('is null for a model with no skin', () => {
		expect(bendTest(THREE, pivotRig())).toBeNull();
	});
});
