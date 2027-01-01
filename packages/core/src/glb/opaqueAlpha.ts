/**
 * Opaque materials whose colour map is see-through where the mesh uses it.
 * An opaque material ignores alpha and draws the colour stored under it, which
 * a texture tool or an image-to-3D model often leaves white or black: hair
 * comes out as a white cap, and nothing in the file is invalid.
 */
import type { Material, Mesh, Object3D, Texture } from 'three';
import type { Three } from './load.ts';

/** Alpha under this (of 255) counts as see-through. */
const CLEAR = 26;
/** The share of a material's surface that has to be see-through to be worth a warning. */
const MIN_SHARE = 0.005;
/** Points looked at per material's mesh, spread by area; every triangle gets at least one. */
const SAMPLES = 4096;
/** A map is read at most this many texels on a side. */
const MAX_SIDE = 1024;

interface AlphaMap {
	width: number;
	height: number;
	/** The alpha of the texel in this column and row. */
	at(x: number, y: number): number;
}

type Pixels = { width?: number; height?: number; data?: ArrayLike<number> };

/** A texture's alpha, or null when it has none to read (no image, or nowhere to draw it). */
function alphaOf(t: Texture): AlphaMap | null {
	const image = t.image as Pixels | null | undefined;
	if (!image?.width || !image.height) return null;
	let { width, height } = image;
	let data = image.data;
	if (!data) {
		const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
		width = Math.max(1, Math.round(width * scale));
		height = Math.max(1, Math.round(height * scale));
		try {
			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;
			const ctx = canvas.getContext('2d', { willReadFrequently: true });
			if (!ctx) return null;
			// Whole texels, not blends of a see-through one and its neighbours.
			ctx.imageSmoothingEnabled = false;
			ctx.drawImage(image as CanvasImageSource, 0, 0, width, height);
			data = ctx.getImageData(0, 0, width, height).data;
		} catch {
			return null;
		}
	}
	if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) return null;
	if (data.length !== width * height * 4) return null;
	const pixels = data;
	return { width, height, at: (x, y) => pixels[(y * width + x) * 4 + 3] };
}

/** The colour map of a material that draws opaque, or null. */
function opaqueMap(m: Material): Texture | null {
	const { map, alphaMap } = m as Material & { map?: Texture | null; alphaMap?: Texture | null };
	return map && !alphaMap && !m.transparent && !m.alphaTest && !m.alphaHash ? map : null;
}

/** The see-through and the whole area of the triangles of `mesh` that use material `slot`. */
function clearArea(THREE: Three, mesh: Mesh, slot: number, map: Texture, alpha: AlphaMap) {
	const geo = mesh.geometry;
	const pos = geo.getAttribute('position');
	const uv = geo.getAttribute(map.channel ? `uv${map.channel}` : 'uv');
	const none = { clear: 0, whole: 0 };
	if (!pos || !uv) return none;
	const count = geo.index ? geo.index.count : pos.count;
	const ranges = Array.isArray(mesh.material)
		? geo.groups.filter((g) => (g.materialIndex ?? 0) === slot)
		: [{ start: 0, count }];
	const corner = (i: number) => (geo.index ? geo.index.getX(i) : i);
	const triangle = new THREE.Triangle();
	const areas: { at: number; area: number }[] = [];
	let whole = 0;
	for (const r of ranges) {
		for (let i = r.start; i + 2 < Math.min(r.start + r.count, count); i += 3) {
			[triangle.a, triangle.b, triangle.c].forEach((p, k) =>
				p.fromBufferAttribute(pos, corner(i + k)).applyMatrix4(mesh.matrixWorld)
			);
			const area = triangle.getArea();
			areas.push({ at: i, area });
			whole += area;
		}
	}
	if (!(whole > 0)) return none;
	if (map.matrixAutoUpdate) map.updateMatrix();
	const [a, b, c, p] = [0, 1, 2, 3].map(() => new THREE.Vector2());
	let clear = 0;
	for (const { at, area } of areas) {
		[a, b, c].forEach((v, k) => v.set(uv.getX(corner(at + k)), uv.getY(corner(at + k))));
		const points = Math.max(1, Math.round((area / whole) * SAMPLES));
		let hits = 0;
		for (let k = 0; k < points; k++) {
			// Evenly spread points (the R2 sequence), the first near the middle.
			let s = (0.33 + k * 0.7548776662466927) % 1;
			let t = (0.33 + k * 0.5698402909980532) % 1;
			if (s + t > 1) [s, t] = [1 - s, 1 - t];
			p.set(a.x + (b.x - a.x) * s + (c.x - a.x) * t, a.y + (b.y - a.y) * s + (c.y - a.y) * t);
			map.transformUv(p);
			const x = Math.min(alpha.width - 1, Math.max(0, Math.floor(p.x * alpha.width)));
			const y = Math.min(alpha.height - 1, Math.max(0, Math.floor(p.y * alpha.height)));
			if (alpha.at(x, y) < CLEAR) hits++;
		}
		clear += (area * hits) / points;
	}
	return { clear, whole };
}

/** One warning per opaque material that is see-through over part of its surface. */
export function opaqueAlphaWarnings(THREE: Three, root: Object3D): string[] {
	const found = new Map<Material, { mesh: string; clear: number; whole: number }>();
	const maps = new Map<Texture, AlphaMap | null>();
	root.traverse((o) => {
		const mesh = o as Mesh;
		if (!mesh.isMesh) return;
		[mesh.material].flat().forEach((m, slot) => {
			const map = m && opaqueMap(m);
			if (!map) return;
			if (!maps.has(map)) maps.set(map, alphaOf(map));
			const alpha = maps.get(map);
			if (!alpha) return;
			const { clear, whole } = clearArea(THREE, mesh, slot, map, alpha);
			const sum = found.get(m) ?? { mesh: mesh.name, clear: 0, whole: 0 };
			found.set(m, { ...sum, clear: sum.clear + clear, whole: sum.whole + whole });
		});
	});
	return [...found].flatMap(([m, { mesh, clear, whole }]) => {
		const share = whole > 0 ? clear / whole : 0;
		if (share < MIN_SHARE) return [];
		const percent = share < 0.1 ? (share * 100).toFixed(1) : (share * 100).toFixed(0);
		return [
			`Material '${m.name || mesh || '(unnamed)'}' is opaque, but its colour map is see-through over ${percent}% of the surface: the colour under it shows, often plain white or black. Look for wrong patches on the sheet, and repaint the map or make the model again.`
		];
	});
}
