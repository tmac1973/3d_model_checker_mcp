/**
 * Inspect and render a live Three.js Object3D + clips without going through
 * GLB bytes or glTF validation. Shared by `checkGlb` (`check.ts`) and native
 * Three.js mode inside the sandboxed kit (`helpers/three/kitEntry.ts`).
 */
import type { AnimationClip } from 'three';
import { bendLines, type BendReport } from './bend.ts';
import { renderBendSheet } from './bendSheet.ts';
import { formatBrief, formatReport } from './format.ts';
import { hasOwnLight, type Lighting } from './lighting.ts';
import { disposeTree, type LoadedGlb, type Three } from './load.ts';
import { inspectMotion, type MotionOptions } from './motion.ts';
import { clipNotes, clipProblems, formatClip, formatClipLines } from './motionFormat.ts';
import { renderMotionSheet } from './motionSheet.ts';
import { boneNameList, bonesOf } from './rig.ts';
import { inspectGlb, type Bounds, type GlbReport } from './report.ts';
import { closeUpBounds, renderSheet, type CloseUp } from './sheet.ts';

export interface ObjectCheckOptions extends MotionOptions {
	maxTriangles?: number;
	/** A clip to show moving: its motion sheet replaces the still sheet. */
	clip?: string;
	/** A part (a node's name, or "head") to show close up in place of the whole. */
	view?: string;
	/** Bend the rig through test poses: their sheet replaces the still sheet. */
	bend?: boolean;
	/** The height it should be (m): the report warns when it is off by over 10%. */
	specHeight?: number;
	/** Native Three.js object (not a GLB): allow non-mesh renderables, skip engine-only warnings. */
	native?: boolean;
	/** How the sheet is lit (`lighting.ts`): the studio, or the model's own lights. */
	lighting?: Lighting;
}

export interface ObjectCheck {
	report: GlbReport;
	text: string;
	/**
	 * The report in brief, for a clean pass (`formatBrief`): set when no clip
	 * has a problem. A host may show it in place of `text` when nothing else
	 * failed.
	 */
	brief?: string;
	/** The render sheet, or null when WebGL couldn't draw it. */
	png: string | null;
	/** The clip the sheet shows moving, when one was asked for. */
	clip?: string;
	/** How the rig took the bend test, when it was asked for: the sheet shows its poses. */
	bend?: BendReport;
	/** What the sheet shows close up, when a view was asked for. */
	closeUp?: string;
	/** That part's own size and triangles, when a view was asked for. */
	view?: ViewPart;
	/** What is wrong with each clip's motion, one line each (`Clip "Walk": …`); empty when nothing is. */
	clipProblems: string[];
}

/** The part a close-up shows, measured on its own. */
export interface ViewPart {
	name: string;
	bounds: Bounds;
	/** Null for the top quarter, which is a slice of the model rather than a node. */
	triangles: number | null;
}

const m2 = (x: number) => x.toFixed(2);

/**
 * The line that measures a close-up's part, since the rest of the report is
 * about the whole model. A staircase framed out of a room kit was reported at
 * the kit's 210 m width (2026-12-18).
 */
export function viewLine(v: ViewPart): string {
	const [x, y, z] = v.bounds.size.map(m2);
	const tris = v.triangles === null ? '' : `, ${v.triangles} triangles`;
	return `Close-up of ${v.name}: ${x} × ${y} × ${z} m (x × y × z)${tris}; bottom at y = ${m2(v.bounds.min[1])}. The size below is the whole model's.`;
}

/**
 * Why a check failed. `argument` names the argument to fix when the object is
 * fine and the call asked for a clip or part it doesn't have.
 */
export interface GlbProblems {
	problems: string[];
	argument?: 'clip' | 'view' | 'lighting' | 'bend';
}

/** The clip to show moving, or the part to show close up; or why there is no such thing. */
function whatToShow(
	THREE: Three,
	gltf: LoadedGlb,
	report: GlbReport,
	opts: Pick<ObjectCheckOptions, 'clip' | 'view' | 'native' | 'lighting' | 'bend'>
):
	| {
			anim: AnimationClip | undefined;
			close: CloseUp | null;
	  }
	| GlbProblems {
	const { clip, view, native } = opts;
	if (opts.lighting === 'model' && !hasOwnLight(gltf.scene)) {
		const what = native ? 'The object' : 'The GLB';
		return {
			problems: [
				`lighting: "model" lights the sheet only by the model's own lights. ${what} has none: add a light (or, from a module, return a THREE.Scene with an environment), or leave lighting out for the studio.`
			],
			argument: 'lighting'
		};
	}
	if (opts.bend && !bonesOf(gltf.scene)) {
		const what = native ? 'The object' : 'The GLB';
		return {
			problems: [`bend needs a model skinned to bones. ${what} has no skinned mesh: rig it first.`],
			argument: 'bend'
		};
	}
	const anim = clip ? gltf.animations.find((a) => a.name === clip) : undefined;
	if (clip && !anim) {
		const names = gltf.animations.map((a) => a.name);
		const none = native ? 'The object has no clips.' : 'The GLB has no clips.';
		const has = names.length ? `Clips: ${names.join(', ')}.` : none;
		return { problems: [`No clip named ${clip}. ${has}`], argument: 'clip' };
	}
	const close = view && !anim ? closeUpBounds(THREE, gltf.scene, view, report.bounds) : null;
	if (close && 'error' in close) return { problems: [close.error], argument: 'view' };
	return { anim, close };
}

/** The line offering the bend test, for a rig that no clip moves yet. */
function unbentLine(gltf: LoadedGlb): string[] {
	if (gltf.animations.length) return [];
	const bones = bonesOf(gltf.scene);
	if (!bones) return [];
	return [
		`Rigged with ${bones.length} bones and no clips: pass bend: true to see how it bends.`,
		`Bones: ${boneNameList(bones.map((b) => b.name))}.`
	];
}

/**
 * The sheet and the text for an already-inspected scene: the still sheet (or a
 * close-up) with a line per clip, or `clip`'s motion sheet and detail. Disposes
 * of the scene either way.
 */
export function describeObject(
	THREE: Three,
	gltf: LoadedGlb,
	report: GlbReport,
	opts: ObjectCheckOptions,
	normalisedFrom?: Bounds
):
	| Pick<
			ObjectCheck,
			'text' | 'brief' | 'png' | 'clip' | 'bend' | 'closeUp' | 'view' | 'clipProblems'
	  >
	| GlbProblems {
	const asked = whatToShow(THREE, gltf, report, opts);
	if ('problems' in asked) {
		disposeTree(gltf.scene);
		return asked;
	}
	const { anim, close } = asked;
	const clips = inspectMotion(THREE, gltf, { clips: opts.clips });
	const motion = anim && clips.find((c) => c.name === anim.name);
	const bent = opts.bend ? renderBendSheet(THREE, gltf.scene, opts.lighting) : null;
	const sheet = () =>
		anim && motion
			? renderMotionSheet(THREE, gltf.scene, anim, motion.fastest, opts.lighting)
			: renderSheet(THREE, gltf.scene, close?.bounds ?? report.bounds, !!close, opts.lighting);
	const png = bent ? bent.png : sheet();
	const rigLines = bent ? bendLines(bent.report) : unbentLine(gltf);
	disposeTree(gltf.scene);
	const clipDetail = motion ? formatClip(motion, png !== null) : undefined;
	const formatted = formatReport(report, {
		normalisedFrom,
		clipLines: formatClipLines(clips),
		clipDetail,
		clip: anim?.name
	});
	const view: ViewPart | undefined = close
		? { name: close.label, bounds: close.bounds, triangles: close.triangles }
		: undefined;
	const withNote = (t: string) =>
		[...(view ? [viewLine(view)] : []), t, ...rigLines, ...(close?.note ? [close.note] : [])].join(
			'\n'
		);
	const problems = clips.flatMap((c) => clipProblems(c).map((p) => `Clip "${c.name}": ${p}.`));
	const notes = clips.flatMap((c) => clipNotes(c).map((n) => `- ${c.name}: ${n}.`));
	const brief = problems.length
		? undefined
		: withNote(formatBrief(report, { normalisedFrom, clipNotes: notes, clipDetail }));
	return {
		text: withNote(formatted),
		brief,
		png,
		clip: anim?.name,
		...(bent ? { bend: bent.report } : {}),
		closeUp: close?.label,
		view,
		clipProblems: problems
	};
}

/** Inspect and render a live Three.js object + clips, then dispose of it. */
export function inspectObject3d(
	THREE: Three,
	gltf: LoadedGlb,
	opts: ObjectCheckOptions = {}
): ObjectCheck | GlbProblems {
	const report = inspectGlb(THREE, gltf, {
		maxTriangles: opts.maxTriangles,
		specHeight: opts.specHeight,
		native: opts.native
	});
	if (report.problems.length) {
		disposeTree(gltf.scene);
		return { problems: report.problems };
	}
	const shown = describeObject(THREE, gltf, report, opts);
	if ('problems' in shown) return shown;
	return { report, ...shown };
}
