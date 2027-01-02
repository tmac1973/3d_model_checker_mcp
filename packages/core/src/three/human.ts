/**
 * `kit.human(object)`: poses and clips for a model rigged with a human-like
 * skeleton. An animation module says where the hips, feet and hands go and how
 * the other bones turn; the knees and elbows bend to fit, so a planted foot
 * stays where it is. Every pose is a change from standing with the arms
 * hanging, whatever pose the model was made in, and whatever its bones' own
 * axes are.
 */
import * as THREE from 'three';
import { boneRole, humanoidOf } from '../glb/bend.ts';
import { bonesOf } from '../glb/rig.ts';

export type Point = [number, number, number];
/** Turns in radians about the model's axes, in order. */
export type Turns = ['x' | 'y' | 'z', number][];
export type HumanSide = 'Left' | 'Right';

export interface HumanPose {
	/** How far the hips move from standing, in metres. */
	hips?: Point;
	/** Each foot: how far it moves from standing, and how far its toes tip down. */
	feet?: Partial<Record<HumanSide, { at?: Point; pitch?: number }>>;
	/** Each hand: the point its wrist goes to (the floor is y = 0), and how far of the way, 0 to 1. */
	hands?: Partial<Record<HumanSide, { to: Point; by?: number }>>;
	/** Other bones' turns, by Godot's names for them or the rig's own. */
	turns?: Record<string, Turns>;
}

export interface StepOptions {
	/** How far a foot travels while planted, in leg lengths. */
	stride?: number;
	/** How high it lifts, in leg lengths. */
	lift?: number;
	/** The share of the time it is on the floor. */
	planted?: number;
}

export interface Human {
	/**
	 * A clip from `pose(u)`, with u from 0 to 1. With `from`, which a one-shot
	 * wants, it starts and ends on that pose and eases out of it and back.
	 */
	clip(
		name: string,
		seconds: number,
		pose: (u: number) => HumanPose,
		options?: { from?: HumanPose }
	): THREE.AnimationClip;
	/** One foot of a walk or run in place at `t` (0 to 1, and round again). */
	step(side: HumanSide, t: number, options?: StepOptions): { at: Point; pitch: number };
	/** Hip to ankle and shoulder to wrist, in metres. */
	leg: number;
	arm: number;
	/** Wrist to fingertips: how far above the floor a wrist stays for the fingers to touch it. */
	hand: number;
}

const SIDES: HumanSide[] = ['Left', 'Right'];
const SPINE = ['Spine', 'Chest', 'UpperChest'];
const KEYS_PER_SECOND = 30;
/** The share of a one-shot, at each end, that it takes to leave its `from` pose. */
const EASE = 0.15;
/** How far a hanging arm stands off the body, and its elbow bends (radians). */
const ARM_OUT = 0.3;
const ELBOW = 0.2;
/** A standing leg's reach, of its full length: a locked knee looks stiff and snaps. */
const STANDING = 0.985;
const REACH = 0.998;
/** A hand may end this far from its point, of the arm's length, before that is an error. */
const SHORT = 0.1;
/** How far the feet come in from a wide stance towards the hips: standing, and walking. */
const STAND_IN = 0.7;
const WALK_IN = 0.85;

const X = new THREE.Vector3(1, 0, 0);
const AXES = { x: X, y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

const quat = () => new THREE.Quaternion();
const vec = (p: Point) => new THREE.Vector3(...p);
const inverse = (q: THREE.Quaternion) => q.clone().invert();

function spun(turns: Turns, bone: string): THREE.Quaternion {
	const q = quat();
	for (const [axis, angle] of turns) {
		if (!AXES[axis]) throw new Error(`kit.human: ${bone} turns about "${axis}"; use x, y or z.`);
		q.premultiply(quat().setFromAxisAngle(AXES[axis], angle));
	}
	return q;
}

/** The turn from a limb along `d0` with its hinge on `h0` to one along `d1` with it on `h1`. */
function swung(d0: THREE.Vector3, h0: THREE.Vector3, d1: THREE.Vector3, h1: THREE.Vector3) {
	const frame = (d: THREE.Vector3, hinge: THREE.Vector3) => {
		const y = d.clone().normalize();
		const z = hinge.clone().cross(y).normalize();
		const m = new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z);
		return quat().setFromRotationMatrix(m);
	};
	return frame(d1, h1).multiply(frame(d0, h0).invert());
}

/** Where the middle joint and the end of a two-bone limb go to reach `to`, bending towards `pole`. */
function reach(
	from: THREE.Vector3,
	to: THREE.Vector3,
	upper: number,
	lower: number,
	pole: THREE.Vector3
) {
	const way = to.clone().sub(from);
	const far = THREE.MathUtils.clamp(
		way.length(),
		Math.abs(upper - lower) * 1.02 + 1e-6,
		(upper + lower) * REACH
	);
	way.normalize();
	const along = (upper * upper - lower * lower + far * far) / (2 * far);
	const out = Math.sqrt(Math.max(0, upper * upper - along * along));
	const side = pole.clone().addScaledVector(way, -pole.dot(way)).normalize();
	return {
		joint: from.clone().addScaledVector(way, along).addScaledVector(side, out),
		end: from.clone().addScaledVector(way, far),
		hinge: way.clone().cross(side).normalize()
	};
}

/** The skeleton's bones under Godot's names for them. */
function namedBones(object: THREE.Object3D): Map<string, THREE.Object3D> {
	const bones = bonesOf(object) ?? [];
	const human = humanoidOf(bones);
	const out = new Map<string, THREE.Object3D>();
	if (!human) {
		throw new Error(
			'kit.human: this model has no human-like skeleton. Turn its bones from the quaternion each one has.'
		);
	}
	const put = (name: string, bone: THREE.Object3D | null | undefined) => {
		if (bone) out.set(name, bone);
	};
	put('Hips', human.limbs.left.upperLeg?.parent);
	human.spine.slice(0, SPINE.length).forEach((b, i) => put(SPINE[i], b));
	put('Neck', human.neck);
	put('Head', human.head);
	for (const s of SIDES) {
		const limbs = human.limbs[s === 'Left' ? 'left' : 'right'];
		put(`${s}UpperArm`, limbs.upperArm);
		put(`${s}LowerArm`, limbs.lowerArm);
		put(`${s}Hand`, limbs.hand);
		put(`${s}UpperLeg`, limbs.upperLeg);
		put(`${s}LowerLeg`, limbs.lowerLeg);
		put(`${s}Foot`, limbs.foot);
	}
	for (const bone of bones) {
		const { side, part } = boneRole(bone.name);
		if (!side) continue;
		const s = side === 'left' ? 'Left' : 'Right';
		if (/^(shoulder|clavicle|collar)$/.test(part)) put(`${s}Shoulder`, bone);
		else if (/^toe(s|base)?$/.test(part)) put(`${s}Toes`, bone);
	}
	const missing = ['Hips', ...SIDES.flatMap((s) => [`${s}Hand`, `${s}Foot`])].filter(
		(n) => !out.has(n)
	);
	if (missing.length) throw new Error(`kit.human: the skeleton has no ${missing.join(', ')}.`);
	return out;
}

/** A pose with everything filled in, so that two can be mixed. */
interface FullPose {
	hips: THREE.Vector3;
	feet: Record<HumanSide, { at: THREE.Vector3; pitch: number }>;
	hands: Partial<Record<HumanSide, { to: THREE.Vector3; by: number }>>;
	/** By the rig's own bone names. */
	turns: Map<string, THREE.Quaternion>;
}

/** `share` of the way from one pose to the other. */
function mixed(a: FullPose, b: FullPose, share: number): FullPose {
	const foot = (s: HumanSide) => ({
		at: a.feet[s].at.clone().lerp(b.feet[s].at, share),
		pitch: THREE.MathUtils.lerp(a.feet[s].pitch, b.feet[s].pitch, share)
	});
	const hands: FullPose['hands'] = {};
	for (const s of SIDES) {
		const [p, q] = [a.hands[s], b.hands[s]];
		if (!p && !q) continue;
		hands[s] = {
			to: (p ?? q)!.to.clone().lerp((q ?? p)!.to, share),
			by: THREE.MathUtils.lerp(p?.by ?? 0, q?.by ?? 0, share)
		};
	}
	const turns = new Map<string, THREE.Quaternion>();
	for (const name of new Set([...a.turns.keys(), ...b.turns.keys()])) {
		const from = a.turns.get(name)?.clone() ?? quat();
		turns.set(name, from.slerp(b.turns.get(name) ?? quat(), share));
	}
	return {
		hips: a.hips.clone().lerp(b.hips, share),
		feet: { Left: foot('Left'), Right: foot('Right') },
		hands,
		turns
	};
}

/** A bone as it is when the figure stands with its arms hanging. */
interface Standing {
	bone: THREE.Object3D;
	parent: string | null;
	/** World position and turn in the pose the model was made in. */
	at: THREE.Vector3;
	rest: THREE.Quaternion;
	/** World turn when standing. */
	turn: THREE.Quaternion;
}

export function human(object: THREE.Object3D): Human {
	object.updateMatrixWorld(true);
	const named = namedBones(object);
	// From here a bone goes by its own name; `own` takes Godot's or the rig's.
	const own = new Map([...named].map(([name, bone]) => [name, bone.name]));
	const b = (name: string) => own.get(name) ?? name;
	const hips = named.get('Hips')!;

	const stand = new Map<string, Standing>();
	hips.traverse((bone) => {
		if (!(bone as THREE.Bone).isBone) return;
		const rest = bone.getWorldQuaternion(quat());
		const parent = bone !== hips && bone.parent ? bone.parent.name : null;
		stand.set(bone.name, {
			bone,
			parent,
			at: bone.getWorldPosition(new THREE.Vector3()),
			rest,
			turn: rest.clone()
		});
	});
	const get = (name: string) => stand.get(b(name))!;
	const between = (from: string, to: string) => get(to).at.clone().sub(get(from).at);

	// Hang the arms: turn each from where the model holds it, and let the hand and fingers follow.
	const hung = new Map<HumanSide, { upper: THREE.Vector3; lower: THREE.Vector3 }>();
	for (const s of SIDES) {
		const out = s === 'Left' ? 1 : -1;
		const upper = new THREE.Vector3(out * Math.sin(ARM_OUT), -Math.cos(ARM_OUT), 0);
		const lower = upper.clone().applyAxisAngle(X, -ELBOW);
		hung.set(s, { upper, lower });
		const aim = (from: string, to: string, way: THREE.Vector3) =>
			quat().setFromUnitVectors(between(from, to).normalize(), way);
		const first = aim(`${s}UpperArm`, `${s}LowerArm`, upper);
		const carried = between(`${s}LowerArm`, `${s}Hand`).normalize().applyQuaternion(first);
		const second = quat().setFromUnitVectors(carried, lower).multiply(first);
		get(`${s}UpperArm`).bone.traverse((bone) => {
			const at = stand.get(bone.name);
			if (at) at.turn = first.clone().multiply(at.rest);
		});
		get(`${s}LowerArm`).bone.traverse((bone) => {
			const at = stand.get(bone.name);
			if (at) at.turn = second.clone().multiply(at.rest);
		});
	}

	const size = (from: string, to: string) => between(from, to).length();
	const leg = size('LeftUpperLeg', 'LeftLowerLeg') + size('LeftLowerLeg', 'LeftFoot');
	const arm = size('LeftUpperArm', 'LeftLowerArm') + size('LeftLowerArm', 'LeftHand');
	// The last finger bone ends before the fingertip does.
	let hand = arm * 0.25;
	for (const s of SIDES) {
		get(`${s}Hand`).bone.traverse((bone) => {
			const at = stand.get(bone.name)?.at;
			if (at) hand = Math.max(hand, at.distanceTo(get(`${s}Hand`).at) * 1.1);
		});
	}
	// How far a foot comes in, of its way from a wide stance to under the hip.
	const inward = (s: HumanSide, share: number) => {
		const foot = get(`${s}Foot`).at.x;
		const hip = get(`${s}UpperLeg`).at.x;
		return Math.abs(foot - hips0.x) > Math.abs(hip - hips0.x) ? (hip - foot) * share : 0;
	};
	const hips0 = get('Hips').at;
	// Feet brought in leave the legs longer than the way down, so the hips rise to take it up.
	const rise = Math.min(
		...SIDES.map((s) => {
			const way = between(`${s}UpperLeg`, `${s}Foot`);
			const long = size(`${s}UpperLeg`, `${s}LowerLeg`) + size(`${s}LowerLeg`, `${s}Foot`);
			const across = Math.hypot(way.x + inward(s, STAND_IN), way.z);
			return Math.sqrt(Math.max(0, (long * STANDING) ** 2 - across ** 2)) + way.y;
		})
	);
	const toes = Math.max(
		...SIDES.map((s) =>
			named.has(`${s}Toes`) ? Math.abs(between(`${s}Foot`, `${s}Toes`).z) * 1.6 : leg * 0.25
		)
	);

	const names = () => [...own.keys()].filter((n) => !/Leg$|Foot$/.test(n)).join(', ');
	const full = (pose: HumanPose): FullPose => {
		for (const name of Object.keys(pose.turns ?? {})) {
			if (!stand.has(b(name))) {
				throw new Error(`kit.human: no bone "${name}". It has: ${names()}.`);
			}
			if (SIDES.some((s) => ['UpperLeg', 'LowerLeg', 'Foot'].some((p) => b(s + p) === b(name)))) {
				throw new Error(`kit.human: move a leg with feet, not with turns ("${name}").`);
			}
		}
		for (const part of ['feet', 'hands'] as const) {
			const bad = Object.keys(pose[part] ?? {}).find((s) => !SIDES.includes(s as HumanSide));
			if (bad) throw new Error(`kit.human: ${part} has "${bad}"; use Left and Right.`);
		}
		const foot = (s: HumanSide) => ({
			at: vec(pose.feet?.[s]?.at ?? [0, 0, 0]),
			pitch: pose.feet?.[s]?.pitch ?? 0
		});
		const hands: FullPose['hands'] = {};
		for (const s of SIDES) {
			const hand = pose.hands?.[s];
			if (hand) hands[s] = { to: vec(hand.to), by: THREE.MathUtils.clamp(hand.by ?? 1, 0, 1) };
		}
		return {
			hips: vec(pose.hips ?? [0, 0, 0]),
			feet: { Left: foot('Left'), Right: foot('Right') },
			hands,
			turns: new Map(Object.entries(pose.turns ?? {}).map(([n, t]) => [b(n), spun(t, n)]))
		};
	};

	/** Each bone's own turn in a pose, and the hips' place. */
	const solve = (pose: FullPose) => {
		const turn = new Map<string, THREE.Quaternion>();
		const at = new Map<string, THREE.Vector3>();
		const hipsAt = hips0
			.clone()
			.add(pose.hips)
			.add(new THREE.Vector3(0, rise, 0));
		// Parents come first, so each bone is carried by what its parent did.
		const place = (name: string) => {
			const me = stand.get(name)!;
			const up = me.parent === null ? null : stand.get(me.parent)!;
			const t = pose.turns.get(name);
			const own = t ? t.clone().multiply(me.turn) : me.turn.clone();
			if (!up) {
				turn.set(name, own);
				at.set(name, hipsAt);
				return;
			}
			const carried = turn.get(me.parent!)!;
			turn.set(name, carried.clone().multiply(inverse(up.turn)).multiply(own));
			const offset = me.at.clone().sub(up.at).applyQuaternion(inverse(up.rest));
			at.set(name, offset.applyQuaternion(carried).add(at.get(me.parent!)!));
		};
		for (const name of stand.keys()) place(name);
		const replace = (root: string) => {
			get(root).bone.traverse((bone) => {
				if (bone.name !== b(root) && stand.has(bone.name)) place(bone.name);
			});
		};

		for (const s of SIDES) {
			const [U, L, F] = [`${s}UpperLeg`, `${s}LowerLeg`, `${s}Foot`];
			const foot = pose.feet[s];
			const to = get(F).at.clone().add(foot.at);
			to.x += inward(s, STAND_IN);
			const from = at.get(b(U))!;
			const r = reach(from, to, size(U, L), size(L, F), AXES.z);
			const set = (name: string, was: THREE.Vector3, is: THREE.Vector3) =>
				turn.set(b(name), swung(was, X, is, X).multiply(get(name).rest));
			set(U, between(U, L), r.joint.clone().sub(from));
			set(L, between(L, F), r.end.clone().sub(r.joint));
			turn.set(b(F), spun([['x', foot.pitch]], F).multiply(get(F).rest));
			replace(F);
		}
		for (const s of SIDES) {
			const hand = pose.hands[s];
			if (!hand || hand.by === 0) continue;
			const { to, by } = hand;
			const [U, L, H] = [`${s}UpperArm`, `${s}LowerArm`, `${s}Hand`];
			const from = at.get(b(U))!;
			// An elbow points back, down and a little out.
			const pole = new THREE.Vector3(s === 'Left' ? 0.4 : -0.4, -0.5, -0.8);
			const r = reach(from, to, size(U, L), size(L, H), pole);
			const short = to.clone().sub(r.end);
			if (by === 1 && short.length() > SHORT * arm) {
				const more = short
					.toArray()
					.map((d) => d.toFixed(2))
					.join(', ');
				throw new Error(
					`kit.human: the ${s.toLowerCase()} hand ends ${Math.round(short.length() * 100)} cm from its point. It gets there with the hips moved by [${more}] more, or part of that and a lean of Spine and Chest.`
				);
			}
			const ways = hung.get(s)!;
			const set = (name: string, was: THREE.Vector3, is: THREE.Vector3) => {
				const there = swung(was, X, is, r.hinge).multiply(get(name).turn);
				turn.get(b(name))!.slerp(there, by);
			};
			set(U, ways.upper, r.joint.clone().sub(from));
			set(L, ways.lower, r.end.clone().sub(r.joint));
			replace(L);
		}

		const local = new Map<string, THREE.Quaternion>();
		for (const [name, me] of stand) {
			const up =
				me.parent === null ? me.bone.parent!.getWorldQuaternion(quat()) : turn.get(me.parent)!;
			local.set(name, inverse(up).multiply(turn.get(name)!));
		}
		return { local, hips: hips.parent!.worldToLocal(hipsAt.clone()) };
	};

	return {
		leg,
		arm,
		hand,
		clip(name, seconds, pose, { from } = {}) {
			const n = Math.max(1, Math.round(seconds * KEYS_PER_SECOND));
			const poses = Array.from({ length: n + 1 }, (_, i) => {
				try {
					const now = full(pose(i / n));
					if (!from) return solve(now);
					const away = Math.min(i / n, 1 - i / n);
					return solve(mixed(full(from), now, THREE.MathUtils.smoothstep(away, 0, EASE)));
				} catch (e) {
					const at = ` (clip "${name}" at ${((i / n) * seconds).toFixed(2)} s)`;
					throw new Error((e instanceof Error ? e.message : String(e)) + at);
				}
			});
			const times = poses.map((_, i) => (i / n) * seconds);
			const tracks: THREE.KeyframeTrack[] = [];
			for (const [bone, me] of stand) {
				const turns = poses.map((p) => p.local.get(bone)!);
				const all = (q: THREE.Quaternion) => turns.every((t) => t.angleTo(q) < 1e-4);
				if (all(me.bone.quaternion)) continue;
				// One key holds a bone still; more would read as a track that should move.
				const keys = all(turns[0]) ? turns.slice(0, 1) : turns;
				keys.forEach((q, i) => {
					if (i && q.dot(keys[i - 1]) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
				});
				tracks.push(
					new THREE.QuaternionKeyframeTrack(
						`${bone}.quaternion`,
						times.slice(0, keys.length),
						keys.flatMap((q) => q.toArray())
					)
				);
			}
			const places = poses.map((p) => p.hips);
			const still = places.every((p) => p.distanceTo(places[0]) < 1e-5);
			const keys = still ? places.slice(0, 1) : places;
			tracks.push(
				new THREE.VectorKeyframeTrack(
					`${hips.name}.position`,
					times.slice(0, keys.length),
					keys.flatMap((p) => p.toArray())
				)
			);
			return new THREE.AnimationClip(name, seconds, tracks);
		},
		step(side, t, { stride = 0.62, lift = 0.1, planted = 0.6 } = {}) {
			const now = t - Math.floor(t);
			const far = stride * leg;
			const x = inward(side, WALK_IN) - inward(side, STAND_IN);
			if (now < planted) return { at: [x, 0, far * (0.5 - now / planted)], pitch: 0 };
			// Through the air it leaves and lands at the planted foot's own speed, so nothing jerks.
			const k = (now - planted) / (1 - planted);
			const v = (-far / planted) * (1 - planted);
			const [k2, k3] = [k * k, k * k * k];
			const z =
				((2 * k3 - 3 * k2 + 1) * -far) / 2 +
				(k3 - 2 * k2 + k) * v +
				((3 * k2 - 2 * k3) * far) / 2 +
				(k3 - k2) * v;
			const up = Math.sin(Math.PI * k) ** 2;
			const pitch = 0.45 * up * (1 - k);
			return { at: [x, lift * leg * up + toes * Math.sin(pitch), z], pitch };
		}
	};
}
