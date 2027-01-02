/**
 * One image to judge a rig by: the model in each pose of the bend test
 * (`bend.ts`), with the edges that stretch too far drawn in red. The same size
 * as the still sheet.
 */
import type { Object3D } from 'three';
import { bendTest, MAX_POSES, type Axes, type BendReport, type BendView } from './bend.ts';
import { lightStage, type Lighting, type Stage } from './lighting.ts';
import type { Three } from './load.ts';
import { forEachWorldVertex, meshesOf, strideFor } from './motionPose.ts';
import type { Vec3 } from './report.ts';
import { releaseRenderer, SHEET_HEIGHT, SHEET_WIDTH, THREE_QUARTER } from './sheet.ts';

const COLUMNS = 4;
export const BEND_CELL = { w: SHEET_WIDTH / COLUMNS, h: SHEET_HEIGHT / (MAX_POSES / COLUMNS) };
/** Room around the model, so a cell's label doesn't cover its head. */
const MARGIN = 1.2;
/** More red lines than this in one cell hide the model. */
const MAX_LINES = 400;

/** Towards the camera, as left, up and front of the model. */
const DIRS: Record<BendView, Vec3> = {
	front: [0, 0, 1],
	'left side': [1, 0, 0],
	'three-quarter': THREE_QUARTER
};

/** Where a pose's cell sits, in sheet pixels from the top left. */
export function bendCell(slot: number): { x: number; y: number } {
	return { x: (slot % COLUMNS) * BEND_CELL.w, y: Math.floor(slot / COLUMNS) * BEND_CELL.h };
}

/** An orthographic camera that frames the model as it is posed now. */
function cameraFor(THREE: Three, root: Object3D, view: BendView, axes: Axes) {
	const [l, u, f] = DIRS[view];
	const dir = new THREE.Vector3()
		.addScaledVector(axes.left, l)
		.addScaledVector(axes.up, u)
		.addScaledVector(axes.front, f)
		.normalize();
	const right = axes.up.clone().cross(dir).normalize();
	const up = dir.clone().cross(right);
	const min = new THREE.Vector3(Infinity, Infinity, Infinity);
	const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
	const p = new THREE.Vector3();
	const q = new THREE.Vector3();
	const meshes = meshesOf(root);
	for (const m of meshes) {
		forEachWorldVertex(THREE, m, strideFor(meshes), (x, y, z) => {
			p.set(x, y, z);
			q.set(p.dot(right), p.dot(up), p.dot(dir));
			min.min(q);
			max.max(q);
		});
	}
	const mid = min.clone().add(max).multiplyScalar(0.5);
	const size = max.clone().sub(min);
	const aspect = BEND_CELL.w / BEND_CELL.h;
	const halfH = (Math.max(size.y, size.x / aspect) / 2) * MARGIN || 0.5;
	const d = Math.max(size.x, size.y, size.z) * 2 + 0.01;
	const cam = new THREE.OrthographicCamera(
		-halfH * aspect,
		halfH * aspect,
		halfH,
		-halfH,
		d / 100,
		d * 3
	);
	const centre = new THREE.Vector3()
		.addScaledVector(right, mid.x)
		.addScaledVector(up, mid.y)
		.addScaledVector(dir, mid.z);
	cam.position.copy(centre).addScaledVector(dir, d);
	cam.up.copy(axes.up);
	cam.lookAt(centre);
	cam.updateMatrixWorld(true);
	return cam;
}

/**
 * Run the bend test and draw its sheet: the report, and the PNG as a data URL
 * (null when WebGL can't draw it). Null when nothing in `root` is skinned.
 */
export function renderBendSheet(
	THREE: Three,
	root: Object3D,
	lighting: Lighting = 'studio'
): { report: BendReport; png: string | null } | null {
	const parent = root.parent;
	const meshes = meshesOf(root);
	const culled = meshes.map((m) => m.frustumCulled);
	const glCanvas = document.createElement('canvas');
	glCanvas.width = SHEET_WIDTH;
	glCanvas.height = SHEET_HEIGHT;
	let renderer: InstanceType<Three['WebGLRenderer']> | null = null;
	let lit: Stage | null = null;
	try {
		renderer = new THREE.WebGLRenderer({
			canvas: glCanvas,
			antialias: true,
			preserveDrawingBuffer: true
		});
		const gl = renderer;
		gl.setSize(SHEET_WIDTH, SHEET_HEIGHT, false);
		const out = document.createElement('canvas');
		out.width = SHEET_WIDTH;
		out.height = SHEET_HEIGHT;
		const ctx = out.getContext('2d');
		if (!ctx) throw new Error('no 2D canvas');
		const scene = new THREE.Scene();
		lit = lightStage(THREE, gl, scene, root, lighting);
		const stage = lit;
		scene.background = stage.background;
		scene.add(root);
		// Three culls a skinned mesh by where it was at rest.
		for (const m of meshes) m.frustumCulled = false;
		gl.setScissorTest(true);
		const marks: (() => void)[] = [];
		const run = bendTest(THREE, root, (pose, axes, edges, slot) => {
			const { w, h } = BEND_CELL;
			const { x, y } = bendCell(slot);
			const cam = cameraFor(THREE, root, pose.view, axes);
			stage.key?.position.copy(cam.position).add(new THREE.Vector3(0, cam.far / 3, 0));
			gl.setViewport(x, SHEET_HEIGHT - y - h, w, h);
			gl.setScissor(x, SHEET_HEIGHT - y - h, w, h);
			gl.render(scene, cam);
			const px = (v: Vec3) => {
				const p = new THREE.Vector3(...v).project(cam);
				return [x + ((p.x + 1) / 2) * w, y + ((1 - p.y) / 2) * h] as const;
			};
			marks.push(() => {
				ctx.strokeStyle = '#ff3030';
				ctx.lineWidth = 1.5;
				ctx.beginPath();
				for (const [a, b] of edges.slice(0, MAX_LINES)) {
					ctx.moveTo(...px(a));
					ctx.lineTo(...px(b));
				}
				ctx.stroke();
				ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
				ctx.lineWidth = 1;
				ctx.strokeRect(x, y, w, h);
				ctx.font = '600 14px sans-serif';
				ctx.textBaseline = 'top';
				ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
				ctx.fillRect(x + 6, y + 6, ctx.measureText(pose.name).width + 12, 21);
				ctx.fillStyle = '#ffffff';
				ctx.fillText(pose.name, x + 12, y + 10);
			});
		});
		if (!run) return null;
		ctx.fillStyle = '#16161a';
		ctx.fillRect(0, 0, SHEET_WIDTH, SHEET_HEIGHT);
		ctx.drawImage(glCanvas, 0, 0);
		marks.forEach((mark) => mark());
		return { report: run.report, png: out.toDataURL('image/png') };
	} catch (e) {
		console.warn('Bend sheet could not draw:', e);
		const run = bendTest(THREE, root);
		return run && { report: run.report, png: null };
	} finally {
		meshes.forEach((m, i) => (m.frustumCulled = culled[i]));
		if (parent) parent.add(root);
		else root.removeFromParent();
		lit?.dispose();
		releaseRenderer(renderer, glCanvas);
	}
}
