/**
 * How a sheet is lit.
 *
 * - "studio" (the default): a grey backdrop, a sky light, a key light that
 *   follows each camera, and a plain room reflected in shiny surfaces. Without
 *   that room a metal or glossy material has nothing to reflect and reads as
 *   flat and dark, which a game with an environment map would never show.
 * - "model": only the lights the model carries, on a dark backdrop, the way a
 *   game scene with its own torches or moonlight would show it. A module that
 *   returns a THREE.Scene with an environment or background gets those too.
 */
import type { Color, DirectionalLight, Object3D, Scene, Texture, WebGLRenderer } from 'three';
import type { Three } from './load.ts';

export const LIGHTINGS = ['studio', 'model'] as const;
export type Lighting = (typeof LIGHTINGS)[number];

const STUDIO_BACKGROUND = 0x8a8a8a;
const MODEL_BACKGROUND = 0x16161a;
/** How strongly the studio room shows in reflections and ambient light. */
const ROOM_INTENSITY = 0.5;

/** A scene the module returned, with what it lights itself by. */
function sceneOf(root: Object3D): Scene | null {
	return (root as Scene).isScene ? (root as Scene) : null;
}

/** Whether `root` lights itself: a light in it, or a Scene's environment. */
export function hasOwnLight(root: Object3D): boolean {
	if (sceneOf(root)?.environment) return true;
	let found = false;
	root.traverse((o) => {
		if ((o as { isLight?: boolean }).isLight) found = true;
	});
	return found;
}

/** A plain grey room with a bright panel overhead and two at the sides. */
function room(THREE: Three): Scene {
	const scene = new THREE.Scene();
	const box = new THREE.BoxGeometry(1, 1, 1);
	const walls = new THREE.Mesh(
		box,
		new THREE.MeshBasicMaterial({ color: 0x666666, side: THREE.BackSide })
	);
	walls.scale.setScalar(20);
	scene.add(walls);
	const panel = (level: number, at: [number, number, number], size: [number, number, number]) => {
		const m = new THREE.Mesh(
			box,
			new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(level, level, level) })
		);
		m.position.set(...at);
		m.scale.set(...size);
		scene.add(m);
	};
	panel(2.5, [0, 9.5, 0], [10, 0.1, 10]);
	panel(2, [-9.5, 3, 2], [0.1, 5, 7]);
	panel(1, [9.5, 2, -2], [0.1, 4, 6]);
	return scene;
}

function disposeScene(scene: Scene) {
	scene.traverse((o) => {
		const m = o as { geometry?: { dispose(): void }; material?: { dispose(): void } };
		m.geometry?.dispose();
		m.material?.dispose();
	});
}

export interface Stage {
	/** The backdrop: the motion sheet clears to it, the still sheet draws it. */
	background: Color | Texture;
	/** The studio's key light, to move with each camera; null under the model's own. */
	key: DirectionalLight | null;
	/** Free the room's environment map. */
	dispose(): void;
}

/**
 * Light `scene`, which will hold `root`, by `lighting`. Call it before the
 * sheet sets its viewports and scissor: the room is rendered with `renderer`.
 */
export function lightStage(
	THREE: Three,
	renderer: WebGLRenderer,
	scene: Scene,
	root: Object3D,
	lighting: Lighting = 'studio'
): Stage {
	if (lighting === 'model') {
		const own = sceneOf(root);
		if (own?.environment) {
			scene.environment = own.environment;
			scene.environmentIntensity = own.environmentIntensity;
		}
		const bg = own?.background;
		const background =
			bg && ((bg as Color).isColor || (bg as Texture).isTexture)
				? (bg as Color | Texture)
				: new THREE.Color(MODEL_BACKGROUND);
		return { background, key: null, dispose: () => {} };
	}
	scene.add(new THREE.HemisphereLight(0xffffff, 0x555555, 1.6));
	const key = new THREE.DirectionalLight(0xffffff, 1.4);
	scene.add(key);
	const pmrem = new THREE.PMREMGenerator(renderer);
	const studio = room(THREE);
	const env = pmrem.fromScene(studio, 0.02);
	disposeScene(studio);
	pmrem.dispose();
	scene.environment = env.texture;
	scene.environmentIntensity = ROOM_INTENSITY;
	return {
		background: new THREE.Color(STUDIO_BACKGROUND),
		key,
		dispose: () => env.dispose()
	};
}
