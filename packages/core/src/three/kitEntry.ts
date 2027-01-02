/**
 * The entry of `static/helpers/three-kit.js` (`scripts/build-three-kit.mjs`):
 * the app's own `three`, its GLB exporter and a small modelling kit, as one
 * classic script. A build module runs in a sandboxed page that can load a
 * classic script from the app's origin but not modules (they would need
 * CORS), so this is how it gets Three.js with no CDN.
 */
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import { ParametricGeometry } from 'three/examples/jsm/geometries/ParametricGeometry.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { inspectObject3d, type ObjectCheckOptions } from '../glb/inspectObject.ts';
import { human } from './human.ts';
import { checkedMergeGeometries } from './merge.ts';
import { createNoise, random } from './noise.ts';

/** The module's images by the path it wrote, filled by the runner before it runs (`textures.ts`). */
const textures = new Map<string, THREE.Texture>();

/**
 * A texture for an image the module named as a string literal. Each call
 * gets its own Texture over the same image, sRGB as a colour map wants, so a
 * module can set one use's colorSpace, repeat or offset without changing
 * another's.
 */
function texture(path: string): THREE.Texture {
	const t = textures.get(path);
	if (!t) {
		throw new Error(
			`kit.texture("${path}"): no such image next to the module (paths are read before build runs, so pass a string literal).`
		);
	}
	return t.clone();
}

/** What a build module's `build(THREE, kit)` gets as `kit`. */
export const kit = {
	mergeGeometries: checkedMergeGeometries,
	mergeVertices,
	RoundedBoxGeometry,
	ConvexGeometry,
	ParametricGeometry,
	createNoise,
	random,
	texture,
	human
};

(globalThis as unknown as { HaruspexThreeKit: unknown }).HaruspexThreeKit = {
	THREE,
	GLTFExporter,
	kit,
	/** A GLB to animate, from its bytes: the page has no network to load one from. */
	loadModel: async (bytes: ArrayBuffer) => {
		const { scene, animations } = await new GLTFLoader().parseAsync(bytes, '');
		return { scene, animations };
	},
	inspectObject: (
		object: THREE.Object3D,
		animations: THREE.AnimationClip[],
		opts?: ObjectCheckOptions
	) => inspectObject3d(THREE, { scene: object, animations }, { ...opts, native: true }),
	setTextures: (map: Record<string, THREE.Texture>) => {
		textures.clear();
		for (const [path, t] of Object.entries(map)) textures.set(path, t);
	}
};
