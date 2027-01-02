/**
 * The bend test: pose a rigged model the way a game will, and measure how its
 * skin takes it. A human-like skeleton, known by its bone names (Mixamo's,
 * Godot's or Blender's), goes through fixed poses; any other has its biggest
 * joints turned one at a time. Edges that pull far past their length in the
 * rest pose show skin that follows the wrong bone. Leaves the rest pose as it was.
 */
import type { Bone, Object3D, SkinnedMesh } from 'three';
import type { Three } from './load.ts';
import { isSkinned, meshesOf, posedBox, strideFor } from './motionPose.ts';
import type { Vec3 } from './report.ts';
import { boneNameList } from './rig.ts';

/** An edge is stretched when it is over this many times its rest length… */
export const STRETCH = 2.5;
/** …and has grown by over this share of the model's height, so tiny edges don't count. */
export const STRETCH_GROWTH = 0.03;
/** How far a joint of a skeleton that isn't human-like is turned. */
const OTHER_DEGREES = 40;
/** Arms no lower than 30° below the shoulders at rest count as held out. */
const ARMS_OUT = -0.5;
export const MAX_POSES = 8;

type Side = 'left' | 'right';
type Limb = 'upperArm' | 'lowerArm' | 'hand' | 'upperLeg' | 'lowerLeg' | 'foot';
type Vec = InstanceType<Three['Vector3']>;

export type BendView = 'front' | 'left side' | 'three-quarter';

/** A stretched edge's ends in the pose, in world space. */
export type StretchedEdge = [Vec3, Vec3];

export interface BendPose {
	name: string;
	view: BendView;
	/** Edges over the limits (`STRETCH`, `STRETCH_GROWTH`). */
	stretched: number;
	/** The edge that grew most: its length at rest and in the pose (m), and the bones its ends follow. */
	worst: { from: number; to: number; bones: [string, string] } | null;
}

export interface BendReport {
	skeleton: 'humanoid' | 'other';
	bones: number;
	/** Each bone's name, as a module finds it. */
	boneNames: string[];
	poses: BendPose[];
	/** What is wrong with the rig itself, whatever the pose. */
	warnings: string[];
}

/** A skeleton's bones by what they are, when it is human-like. */
export interface Humanoid {
	limbs: Record<Side, Record<Limb, Bone | undefined>>;
	/** From the hips up: every spine and chest bone. */
	spine: Bone[];
	neck?: Bone;
	head?: Bone;
}

const LIMBS: Record<string, Limb> = {
	arm: 'upperArm',
	upperarm: 'upperArm',
	uparm: 'upperArm',
	forearm: 'lowerArm',
	lowerarm: 'lowerArm',
	hand: 'hand',
	upleg: 'upperLeg',
	upperleg: 'upperLeg',
	thigh: 'upperLeg',
	leg: 'lowerLeg',
	lowerleg: 'lowerLeg',
	shin: 'lowerLeg',
	calf: 'lowerLeg',
	foot: 'foot'
};
const SIDES: Record<string, Side> = { left: 'left', l: 'left', right: 'right', r: 'right' };

/** A bone's side and what it is: `mixamorigLeftForeArm`, `LeftLowerArm` and `forearm_L` are one. */
export function boneRole(name: string): { side: Side | null; part: string } {
	const words = name
		.replace(/^.*mixamorig\d*/i, '')
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map((w) => w.toLowerCase());
	const at = words.findIndex((w) => w in SIDES);
	const side = at < 0 ? null : SIDES[words[at]];
	return { side, part: words.filter((_, i) => i !== at).join('') };
}

/** The bones of a human-like skeleton, or null when the names don't make one. */
export function humanoidOf(bones: Bone[]): Humanoid | null {
	const limbs = { left: {}, right: {} } as Humanoid['limbs'];
	const out: Humanoid = { limbs, spine: [] };
	for (const bone of bones) {
		const { side, part } = boneRole(bone.name);
		const limb = LIMBS[part];
		if (side && limb) limbs[side][limb] ??= bone;
		else if (!side && /^(spine|chest|upperchest)\d*$/.test(part)) out.spine.push(bone);
		else if (!side && /^neck\d*$/.test(part)) out.neck ??= bone;
		else if (!side && part === 'head') out.head ??= bone;
	}
	const whole = (['left', 'right'] as const).every(
		(s) => limbs[s].upperArm && limbs[s].lowerArm && limbs[s].upperLeg && limbs[s].lowerLeg
	);
	return whole ? out : null;
}

/** The model's own directions: its left, up and front. */
export interface Axes {
	left: Vec;
	up: Vec;
	front: Vec;
}

const worldPosition = (THREE: Three, o: Object3D) => o.getWorldPosition(new THREE.Vector3());

function axesOf(THREE: Three, h: Humanoid | null): Axes {
	const up = new THREE.Vector3(0, 1, 0);
	const left = new THREE.Vector3(1, 0, 0);
	if (h) {
		const hip = (s: Side) => worldPosition(THREE, h.limbs[s].upperLeg!);
		const across = hip('left').sub(hip('right')).setY(0);
		if (across.lengthSq() > 1e-12) left.copy(across.normalize());
	}
	return { left, up, front: left.clone().cross(up) };
}

/** Turn `bone` by a rotation given in world space, keeping where it sits. */
function turnWorld(THREE: Three, bone: Object3D, q: InstanceType<Three['Quaternion']>): void {
	const parent = bone.parent
		? bone.parent.getWorldQuaternion(new THREE.Quaternion())
		: new THREE.Quaternion();
	bone.quaternion.premultiply(parent).premultiply(q).premultiply(parent.invert());
	bone.updateWorldMatrix(false, true);
}

/** Where a bone points: at `end`, or else at its first child bone; null for a tip. */
function pointing(THREE: Three, bone: Object3D, end?: Object3D): Vec | null {
	const to = end ?? bone.children.find((c) => (c as Bone).isBone);
	if (!to) return null;
	const d = worldPosition(THREE, to).sub(worldPosition(THREE, bone));
	return d.lengthSq() > 1e-12 ? d.normalize() : null;
}

/** Turn `bone` until it points along `target`. */
function aim(THREE: Three, bone: Object3D, end: Object3D | undefined, target: Vec): void {
	const now = pointing(THREE, bone, end);
	if (!now) return;
	turnWorld(THREE, bone, new THREE.Quaternion().setFromUnitVectors(now, target.normalize()));
}

/** Bend `bone` by `degrees` from where it points toward `toward`. */
function flex(
	THREE: Three,
	bone: Object3D,
	end: Object3D | undefined,
	toward: Vec,
	degrees: number
): void {
	const now = pointing(THREE, bone, end);
	if (!now) return;
	const axis = now.clone().cross(toward);
	if (axis.lengthSq() < 1e-8) return;
	const q = new THREE.Quaternion();
	turnWorld(THREE, bone, q.setFromAxisAngle(axis.normalize(), (degrees * Math.PI) / 180));
}

interface PoseStep {
	name: string;
	view: BendView;
	apply(): void;
}

function humanPoses(THREE: Three, h: Humanoid, axes: Axes): PoseStep[] {
	const { left, up, front } = axes;
	const back = front.clone().negate();
	const mix = (l: number, u: number, f: number) =>
		new THREE.Vector3().addScaledVector(left, l).addScaledVector(up, u).addScaledVector(front, f);
	const both = (fn: (limbs: Record<Limb, Bone | undefined>, out: number) => void) => () => {
		fn(h.limbs.left, 1);
		fn(h.limbs.right, -1);
	};
	const turn = (bone: Object3D, axis: Vec, degrees: number) =>
		turnWorld(
			THREE,
			bone,
			new THREE.Quaternion().setFromAxisAngle(axis, (degrees * Math.PI) / 180)
		);
	const spine = (axis: Vec, degrees: number) =>
		h.spine.forEach((b) => turn(b, axis, degrees / h.spine.length));
	// A model that stands with its arms out (a T-pose) spends its life with them
	// down, and raising them says little: test the move that matters.
	const armsOut = (['left', 'right'] as const).every((s) => {
		const along = pointing(THREE, h.limbs[s].upperArm!, h.limbs[s].lowerArm);
		return along !== null && along.dot(up) > ARMS_OUT;
	});
	const poses: PoseStep[] = [
		{
			name: armsOut ? 'Arms lowered' : 'Arms raised',
			view: 'front',
			apply: both((b, out) =>
				aim(
					THREE,
					b.upperArm!,
					b.lowerArm,
					armsOut ? mix(out * 0.25, -1, 0) : mix(out * 0.87, 0.5, 0)
				)
			)
		},
		{
			name: 'Arms forward',
			view: 'three-quarter',
			apply: both((b, out) => aim(THREE, b.upperArm!, b.lowerArm, mix(out * 0.15, 0, 1)))
		},
		{
			name: 'Elbows bent 90°',
			view: 'three-quarter',
			apply: both((b) => flex(THREE, b.lowerArm!, b.hand, front, 90))
		},
		{
			name: 'Left leg forward 70°',
			view: 'left side',
			apply: () => flex(THREE, h.limbs.left.upperLeg!, h.limbs.left.lowerLeg, front, 70)
		},
		{
			name: 'Left knee bent 90°',
			view: 'left side',
			apply: () => flex(THREE, h.limbs.left.lowerLeg!, h.limbs.left.foot, back, 90)
		},
		{
			name: 'Sitting',
			view: 'three-quarter',
			apply: both((b, out) => {
				aim(THREE, b.upperLeg!, b.lowerLeg, mix(out * 0.25, -0.1, 1));
				aim(THREE, b.lowerLeg!, b.foot, mix(0, -1, 0));
			})
		}
	];
	if (h.spine.length) {
		poses.push({ name: 'Bent forward 45°', view: 'left side', apply: () => spine(left, 45) });
	}
	const neck = h.head ?? h.neck;
	if (h.spine.length || neck) {
		poses.push({
			name: 'Twisted 40°, head turned',
			view: 'front',
			apply: () => {
				spine(up, 40);
				if (neck) turn(neck, up, 40);
			}
		});
	}
	return poses;
}

const TIP_SHARE = 0.01;
const BODY_SHARE = 0.6;

/** Turn the joints that move most of the skin, one each, leaving out the root and the tips. */
function otherPoses(THREE: Three, bones: Bone[], own: Map<Bone, number>, axes: Axes): PoseStep[] {
	const total = [...own.values()].reduce((n, x) => n + x, 0) || 1;
	const under = (b: Bone) => {
		let n = 0;
		b.traverse((o) => (n += own.get(o as Bone) ?? 0));
		return n / total;
	};
	return bones
		.map((bone) => ({ bone, share: under(bone) }))
		.filter((x) => x.share >= TIP_SHARE && x.share <= BODY_SHARE)
		.sort((a, b) => b.share - a.share)
		.slice(0, MAX_POSES)
		.map(({ bone }) => ({
			name: `${bone.name || '(unnamed bone)'} ${OTHER_DEGREES}°`,
			view: 'three-quarter' as const,
			apply: () => {
				const along = pointing(THREE, bone);
				// Lift it, or for one that already stands, tip it forward.
				const upright = along !== null && Math.abs(along.y) > 0.8;
				const toward = upright ? axes.front : axes.up;
				if (along) flex(THREE, bone, undefined, toward, OTHER_DEGREES);
				else {
					const q = new THREE.Quaternion();
					turnWorld(THREE, bone, q.setFromAxisAngle(axes.left, (OTHER_DEGREES * Math.PI) / 180));
				}
			}
		}));
}

/** One skinned mesh's vertices at rest, and the bone each follows most. */
interface Skin {
	mesh: SkinnedMesh;
	rest: Float32Array;
	follows: Uint16Array;
	index: ArrayLike<number> | null;
	unweighted: number;
}

/** Every vertex where the skeleton puts it, in world space. */
function worldVertices(THREE: Three, mesh: SkinnedMesh): Float32Array {
	const n = mesh.geometry.getAttribute('position').count;
	const out = new Float32Array(n * 3);
	const v = new THREE.Vector3();
	for (let i = 0; i < n; i++) {
		mesh
			.getVertexPosition(i, v)
			.applyMatrix4(mesh.matrixWorld)
			.toArray(out, i * 3);
	}
	return out;
}

function readSkin(THREE: Three, mesh: SkinnedMesh): Skin {
	const idx = mesh.geometry.getAttribute('skinIndex');
	const wt = mesh.geometry.getAttribute('skinWeight');
	const follows = new Uint16Array(idx.count);
	let unweighted = 0;
	for (let i = 0; i < idx.count; i++) {
		let best = 0;
		for (let j = 1; j < 4; j++) if (wt.getComponent(i, j) > wt.getComponent(i, best)) best = j;
		follows[i] = idx.getComponent(i, best);
		if (!(wt.getComponent(i, best) > 0)) unweighted++;
	}
	const index = mesh.geometry.index?.array ?? null;
	return { mesh, rest: worldVertices(THREE, mesh), follows, index, unweighted };
}

const edgeLength = (p: Float32Array, a: number, b: number) =>
	Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
const pointAt = (p: Float32Array, i: number): Vec3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];

/** The edges of `skins` the pose they are in pulls past the limits. */
function measure(
	THREE: Three,
	skins: Skin[],
	height: number
): { edges: StretchedEdge[]; worst: BendPose['worst'] } {
	const edges: StretchedEdge[] = [];
	let worst: BendPose['worst'] = null;
	for (const { mesh, rest, follows, index } of skins) {
		const now = worldVertices(THREE, mesh);
		const seen = new Set<string>();
		const count = index ? index.length : rest.length / 3;
		const at = (i: number) => (index ? index[i] : i);
		for (let i = 0; i < count; i++) {
			const a = at(i);
			const b = at(i % 3 === 2 ? i - 2 : i + 1);
			const from = edgeLength(rest, a, b);
			const to = edgeLength(now, a, b);
			if (to <= from * STRETCH || to - from <= height * STRETCH_GROWTH) continue;
			const key = a < b ? `${a},${b}` : `${b},${a}`;
			if (seen.has(key)) continue;
			seen.add(key);
			edges.push([pointAt(now, a), pointAt(now, b)]);
			if (!worst || to - from > worst.to - worst.from) {
				const name = (v: number) => mesh.skeleton.bones[follows[v]]?.name || `bone ${follows[v]}`;
				worst = { from, to, bones: [name(a), name(b)] };
			}
		}
	}
	return { edges, worst };
}

/** What is wrong with the rig before anything bends. */
function rigWarnings(skins: Skin[], human: Humanoid | null, axes: Axes): string[] {
	const out: string[] = [];
	const loose = skins.reduce((n, s) => n + s.unweighted, 0);
	if (loose) {
		out.push(
			`${loose} ${loose === 1 ? 'vertex follows' : 'vertices follow'} no bone, and will stay behind when it moves.`
		);
	}
	if (human && axes.front.z < 0.7) {
		out.push(
			'By its Left and Right bones the model does not face +z: it is turned, or the sides are swapped. Clips made for other models will play the wrong way round.'
		);
	}
	return out;
}

export interface BendRun {
	report: BendReport;
	axes: Axes;
}

/**
 * Put `root` through its poses. `draw` is called in each with the edges that
 * stretch; the rest pose is back when this returns. Null when nothing is skinned.
 */
export function bendTest(
	THREE: Three,
	root: Object3D,
	draw?: (pose: BendPose, axes: Axes, edges: StretchedEdge[], slot: number) => void
): BendRun | null {
	root.updateMatrixWorld(true);
	const meshes = meshesOf(root);
	const skinned = meshes.filter(isSkinned);
	if (!skinned.length) return null;
	const bones = [...new Set(skinned.flatMap((m) => m.skeleton.bones))];
	const human = humanoidOf(bones);
	const axes = axesOf(THREE, human);
	const box = posedBox(THREE, meshes, strideFor(meshes));
	const height = box.max.y - box.min.y;
	const skins = skinned.map((m) => readSkin(THREE, m));
	const own = new Map<Bone, number>();
	for (const { mesh, follows } of skins) {
		for (const b of follows) {
			const bone = mesh.skeleton.bones[b];
			if (bone) own.set(bone, (own.get(bone) ?? 0) + 1);
		}
	}
	const steps = human ? humanPoses(THREE, human, axes) : otherPoses(THREE, bones, own, axes);
	const rest = bones.map((b) => b.quaternion.clone());
	const restore = () => {
		bones.forEach((b, i) => b.quaternion.copy(rest[i]));
		root.updateMatrixWorld(true);
	};
	const poses: BendPose[] = [];
	try {
		steps.forEach(({ name, view, apply }, slot) => {
			apply();
			root.updateMatrixWorld(true);
			const { edges, worst } = measure(THREE, skins, height);
			const pose = { name, view, stretched: edges.length, worst };
			poses.push(pose);
			draw?.(pose, axes, edges, slot);
			restore();
		});
	} finally {
		restore();
	}
	const report: BendReport = {
		skeleton: human ? 'humanoid' : 'other',
		bones: bones.length,
		boneNames: bones.map((b) => b.name),
		poses,
		warnings: rigWarnings(skins, human, axes)
	};
	return { report, axes };
}

const cm = (m: number) => `${(m * 100).toFixed(m < 0.1 ? 1 : 0)} cm`;

/** The report's lines about the bend test. */
export function bendLines(r: BendReport): string[] {
	const kind = r.skeleton === 'humanoid' ? 'a human-like skeleton' : 'a skeleton';
	const head = `Bend test: ${kind} of ${r.bones} bones, in ${r.poses.length} ${r.poses.length === 1 ? 'pose' : 'poses'}.`;
	const bad = r.poses.filter((p) => p.worst);
	const lines = bad.map(({ name, stretched, worst }) => {
		const [a, b] = worst!.bones;
		const where = a === b ? `on ${a}` : `between ${a} and ${b}`;
		const edges = stretched === 1 ? '1 edge stretches' : `${stretched} edges stretch`;
		return `- ${name}: ${edges} (red on the sheet), the worst from ${cm(worst!.from)} to ${cm(worst!.to)}, ${where}.`;
	});
	if (!bad.length) lines.push('- No edge stretches far past its length at rest.');
	const names = `Bones: ${boneNameList(r.boneNames)}.`;
	return [head, names, ...r.warnings.map((w) => `- ${w}`), ...lines];
}
