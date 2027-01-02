import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { human, type HumanPose } from './human';
import { random } from './noise';

type Names = 'godot' | 'mixamo';
const MIXAMO: Record<string, string> = {
	Chest: 'Spine1',
	UpperChest: 'Spine2',
	UpperArm: 'Arm',
	LowerArm: 'ForeArm',
	UpperLeg: 'UpLeg',
	LowerLeg: 'Leg',
	Toes: 'ToeBase'
};

/** A figure 1.8 m tall whose arms are `raised` from hanging, its bones' own axes pointing anywhere. */
function figure(raised = Math.PI / 2, names: Names = 'godot') {
	const rand = random(7);
	const called = (name: string) => {
		const [, side, part] = /^(Left|Right)?(.*)$/.exec(name)!;
		return names === 'godot' ? name : `mixamorig${side ?? ''}${MIXAMO[part] ?? part}`;
	};
	const points: [string, string | null, [number, number, number]][] = [
		['Hips', null, [0, 0.95, 0]],
		['Spine', 'Hips', [0, 1.05, 0]],
		['Chest', 'Spine', [0, 1.2, 0]],
		['UpperChest', 'Chest', [0, 1.35, 0]],
		['Neck', 'UpperChest', [0, 1.5, 0]],
		['Head', 'Neck', [0, 1.6, 0]]
	];
	for (const [s, x] of [
		['Left', 1],
		['Right', -1]
	] as const) {
		const along = (d: number): [number, number, number] => [
			x * (0.18 + d * Math.sin(raised)),
			1.42 - d * Math.cos(raised),
			0
		];
		points.push(
			[`${s}Shoulder`, 'UpperChest', [0.05 * x, 1.42, 0]],
			[`${s}UpperArm`, `${s}Shoulder`, along(0)],
			[`${s}LowerArm`, `${s}UpperArm`, along(0.28)],
			[`${s}Hand`, `${s}LowerArm`, along(0.53)],
			[`${s}UpperLeg`, 'Hips', [0.1 * x, 0.9, 0]],
			[`${s}LowerLeg`, `${s}UpperLeg`, [0.17 * x, 0.5, 0.01]],
			[`${s}Foot`, `${s}LowerLeg`, [0.24 * x, 0.08, 0]],
			[`${s}Toes`, `${s}Foot`, [0.24 * x, 0.03, 0.14]]
		);
	}
	const root = new THREE.Group();
	const bones = new Map<string, THREE.Bone>();
	for (const [name, parent, at] of points) {
		const bone = new THREE.Bone();
		bone.name = called(name);
		const up = parent ? bones.get(parent)! : root;
		up.add(bone);
		root.updateMatrixWorld(true);
		bone.position.copy(up.worldToLocal(new THREE.Vector3(...at)));
		bone.quaternion.set(rand() - 0.5, rand() - 0.5, rand() - 0.5, rand()).normalize();
		bones.set(name, bone);
	}
	root.updateMatrixWorld(true);
	const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
	root.add(mesh);
	mesh.bind(new THREE.Skeleton([...bones.values()]));
	const at = (name: string) => bones.get(name)!.getWorldPosition(new THREE.Vector3());
	/** Show one moment of a clip, as a game would play it. */
	const show = (clip: THREE.AnimationClip, time: number) => {
		const mixer = new THREE.AnimationMixer(root);
		mixer.clipAction(clip).play();
		mixer.setTime(time);
		root.updateMatrixWorld(true);
	};
	let rig: ReturnType<typeof human> | undefined;
	const pose = (p: HumanPose) =>
		show(
			(rig ??= human(root)).clip('Pose', 1, () => p),
			0
		);
	return { root, at, show, pose, called };
}

const near = (v: THREE.Vector3, [x, y, z]: [number, number, number], within = 1e-3) =>
	expect(v.distanceTo(new THREE.Vector3(x, y, z))).toBeLessThan(within);

describe('kit.human', () => {
	it.each([
		['a T-pose', Math.PI / 2],
		['lowered arms', Math.PI / 4],
		['hanging arms', 0.05]
	])('stands with straight legs and hanging arms from %s', (_, raised) => {
		const f = figure(raised);
		const feet = f.at('LeftFoot');
		f.pose({});
		const [hand, shoulder] = [f.at('LeftHand'), f.at('LeftUpperArm')];
		expect(hand.y).toBeLessThan(shoulder.y - 0.48);
		expect(hand.x).toBeGreaterThan(shoulder.x);
		expect(hand.z).toBeGreaterThan(0);
		expect(f.at('LeftFoot').y).toBeCloseTo(feet.y, 3);
		expect(f.at('LeftFoot').x).toBeLessThan(feet.x - 0.08);
		const { leg } = human(figure(raised).root);
		const reach = f.at('LeftUpperLeg').distanceTo(f.at('LeftFoot'));
		expect(reach / leg).toBeCloseTo(0.985, 2);
	});

	it('keeps the feet where they are while the hips move and turn, and bends the knees forward', () => {
		const f = figure();
		f.pose({});
		const [left, right, toes] = [f.at('LeftFoot'), f.at('RightFoot'), f.at('LeftToes')];
		f.pose({ hips: [0.05, -0.3, -0.1], turns: { Hips: [['y', 0.4]] } });
		near(f.at('LeftFoot'), left.toArray());
		near(f.at('RightFoot'), right.toArray());
		near(f.at('LeftToes'), toes.toArray());
		const knee = f.at('LeftLowerLeg');
		expect(knee.z).toBeGreaterThan((f.at('LeftUpperLeg').z + left.z) / 2 + 0.1);
	});

	it('swings an arm ahead and overhead by x, and bends the elbow forward', () => {
		const f = figure();
		f.pose({ turns: { RightUpperArm: [['x', -1.5]] } });
		expect(f.at('RightHand').z).toBeGreaterThan(0.4);
		f.pose({ turns: { RightUpperArm: [['x', -2.7]] } });
		expect(f.at('RightHand').y).toBeGreaterThan(1.8);
		f.pose({ turns: { RightLowerArm: [['x', -1.4]] } });
		expect(f.at('RightHand').z).toBeGreaterThan(0.2);
		f.pose({ turns: { LeftUpperArm: [['z', 1.2]] } });
		expect(f.at('LeftHand').x).toBeGreaterThan(0.6);
	});

	it('puts a hand on a point, wherever the body goes, with the elbow behind', () => {
		const f = figure();
		const to: [number, number, number] = [-0.15, 0.2, 0.3];
		f.pose({
			hips: [0, -0.55, -0.1],
			turns: { Spine: [['x', 0.7]], Chest: [['x', 0.4]] },
			hands: { Right: { to } }
		});
		near(f.at('RightHand'), to);
		const middle = f.at('RightUpperArm').add(f.at('RightHand')).multiplyScalar(0.5);
		expect(f.at('RightLowerArm').z).toBeLessThan(middle.z);
	});

	it('says how far a hand falls short of its point, when, and what gets it there', () => {
		const hands = { Right: { to: [-0.2, 0.3, 0.4] as [number, number, number] } };
		let said = '';
		try {
			figure().pose({ hands });
		} catch (e) {
			said = String(e);
		}
		expect(said).toMatch(/right hand ends \d+ cm from its point.* \(clip "Pose" at 0\.00 s\)/);
		const more = /moved by \[(.*?)\]/.exec(said)![1].split(', ').map(Number);
		const f = figure();
		f.pose({ hips: more as [number, number, number], hands });
		near(f.at('RightHand'), hands.Right.to, 0.02);
	});

	it('moves a hand part of the way, from where its turns leave it', () => {
		const f = figure();
		f.pose({});
		const start = f.at('RightHand');
		const to: [number, number, number] = [-0.2, 1.3, 0.4];
		f.pose({ hands: { Right: { to, by: 0 } } });
		near(f.at('RightHand'), start.toArray());
		f.pose({ hands: { Right: { to, by: 0.5 } } });
		const half = f.at('RightHand');
		expect(half.distanceTo(start)).toBeGreaterThan(0.1);
		expect(half.distanceTo(new THREE.Vector3(...to))).toBeGreaterThan(0.1);
	});

	it('walks in place: a planted foot stays on the floor and moves back at one speed', () => {
		const f = figure();
		const h = human(f.root);
		const walk = h.clip('Walk', 1, (u) => ({
			hips: [0, -0.05, 0],
			feet: { Left: h.step('Left', u), Right: h.step('Right', u + 0.5) }
		}));
		const seen = [0.1, 0.2, 0.3, 0.4, 0.5].map((t) => (f.show(walk, t), f.at('LeftFoot')));
		for (const p of seen) expect(p.y).toBeCloseTo(seen[0].y, 3);
		const steps = seen.slice(1).map((p, i) => p.z - seen[i].z);
		for (const d of steps) expect(d).toBeCloseTo((-0.62 * h.leg * 0.1) / 0.6, 3);
		f.show(walk, 0.8);
		expect(f.at('LeftFoot').y).toBeGreaterThan(seen[0].y + 0.05);
	});

	it('takes Mixamo skeletons, and the rig’s own bone names beside Godot’s', () => {
		const [g, m] = [figure(1.2), figure(1.2, 'mixamo')];
		g.pose({ turns: { LeftLowerArm: [['x', -1]], UpperChest: [['y', 0.4]] } });
		m.pose({ turns: { mixamorigLeftForeArm: [['x', -1]], UpperChest: [['y', 0.4]] } });
		near(m.at('LeftHand'), g.at('LeftHand').toArray());
	});

	it('works on a model scaled and moved by its node', () => {
		const f = figure();
		const holder = new THREE.Group();
		holder.scale.setScalar(1.5);
		holder.position.y = 0.2;
		for (const c of [...f.root.children]) holder.add(c);
		f.root.add(holder);
		f.pose({ hips: [0, -0.3, 0], hands: { Left: { to: [0.4, 1.5, 0.5] } } });
		near(f.at('LeftHand'), [0.4, 1.5, 0.5]);
		expect(f.at('LeftFoot').y).toBeCloseTo(0.2 + 0.08 * 1.5, 3);
	});

	it('gives a bone that holds still one key, and none to one at rest', () => {
		const f = figure();
		const clip = human(f.root).clip('Nod', 1, (u) => ({
			turns: { Head: [['x', 0.3 * Math.sin(u * 2 * Math.PI)]] }
		}));
		const keys = new Map(clip.tracks.map((t) => [t.name, t.times.length]));
		expect(keys.get('Head.quaternion')).toBe(31);
		expect(keys.get('LeftUpperArm.quaternion')).toBe(1);
		expect(keys.get('Hips.position')).toBe(1);
		expect(keys.has('Spine.quaternion')).toBe(false);
	});

	it('starts and ends a one-shot on the pose it comes from, feet planted all the way', () => {
		const f = figure();
		const h = human(f.root);
		const idle: HumanPose = {
			hips: [0, -0.02, 0],
			turns: { RightUpperArm: [['z', -0.3]], RightLowerArm: [['x', -0.4]] }
		};
		f.show(
			h.clip('Idle', 1, () => idle),
			0
		);
		const [hand, foot] = [f.at('RightHand'), f.at('RightFoot')];
		const reach = h.clip(
			'Reach',
			1,
			() => ({ hips: [0, -0.2, 0], hands: { Right: { to: [-0.2, 1.1, 0.4] } } }),
			{ from: idle }
		);
		for (const t of [0, 0.99999]) {
			f.show(reach, t);
			near(f.at('RightHand'), hand.toArray());
		}
		for (const t of [0.05, 0.1, 0.5, 0.95]) {
			f.show(reach, t);
			near(f.at('RightFoot'), foot.toArray(), 5e-3);
		}
		f.show(reach, 0.5);
		near(f.at('RightHand'), [-0.2, 1.1, 0.4]);
	});

	it('measures a hand to its fingertips, when it has fingers', () => {
		const f = figure(Math.PI / 2);
		const without = human(f.root);
		expect(without.hand).toBeCloseTo(without.arm * 0.25, 5);
		const finger = new THREE.Bone();
		finger.name = 'bone_1';
		const wrist = f.root.getObjectByName('LeftHand')!;
		wrist.add(finger);
		finger.position.copy(wrist.worldToLocal(f.at('LeftHand').add(new THREE.Vector3(0.16, 0, 0))));
		expect(human(f.root).hand).toBeCloseTo(0.176, 3);
	});

	it('says what is wrong with a pose, or with the model', () => {
		const f = figure();
		expect(() => f.pose({ turns: { Tail: [['x', 1]] } })).toThrow(/no bone "Tail"\. It has: Hips/);
		expect(() => f.pose({ turns: { LeftLowerLeg: [['x', 1]] } })).toThrow(/with feet, not/);
		expect(() => f.pose({ turns: { Head: [['w' as 'x', 1]] } })).toThrow(/use x, y or z/);
		expect(() => f.pose({ feet: { left: {} } as HumanPose['feet'] })).toThrow(/Left and Right/);
		expect(() => human(new THREE.Group())).toThrow(/no human-like skeleton/);
	});
});
