import { beforeEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => new Map<string, number[]>());
const io = vi.hoisted(() => ({
	read: vi.fn(async (path: string) => {
		const f = files.get(path);
		if (!f) throw 'No such file';
		return f;
	}),
	write: vi.fn(async (path: string, bytes: number[]) => {
		files.set(path, bytes);
	})
}));
const runner = vi.hoisted(() => ({ runBuildModule: vi.fn() }));
vi.mock('./runModule.ts', () => runner);
const glb = vi.hoisted(() => ({ checkGlb: vi.fn() }));
vi.mock('../glb/check.ts', () => glb);

import { runCheck3d, type Check3dHost } from './call.ts';
import { readGltf } from '../glb/gltfJson.ts';
import { BEND_NOTE, closeUpNote, MOTION_NOTE, SHEET_NOTE } from './load.ts';

const GLB = new Uint8Array([103, 108, 84, 70]);
const NORMALISED = new Uint8Array([9, 9]);
const PNG = 'data:image/png;base64,AA';
const MODULE = 'export default (THREE) => new THREE.Group();';
const enc = (s: string) => [...new TextEncoder().encode(s)];

/** A host as an agent app would be: files under /proj, and a model that may see. */
function ctx(over: { visionSupported?: boolean } = {}) {
	return {
		visionSupported: true,
		pendingImages: [] as { path: string; dataUrl: string }[],
		...over
	};
}

function host(c: ReturnType<typeof ctx>): Check3dHost {
	return {
		read: (path) => io.read(path),
		write: async (path, bytes) => {
			await io.write(path, [...bytes]);
			return null;
		},
		cwd: '/proj',
		runFrame: vi.fn(),
		attachSheet: (path, png) => {
			if (!c.visionSupported) return false;
			c.pendingImages.push({ path, dataUrl: png });
			return true;
		}
	};
}

/** The reply as a tool result: an error as the JSON an agent gets, or the text and sheet. */
async function call(args: Record<string, unknown>, c = ctx()) {
	const reply = await runCheck3d(args, host(c));
	if ('error' in reply) return { result: JSON.stringify({ error: reply.error }) };
	return { result: reply.text, thumbDataUrl: reply.png };
}

beforeEach(() => {
	files.clear();
	io.write.mockClear();
	runner.runBuildModule.mockReset().mockResolvedValue({ glb: GLB, errors: [], missingTracks: [] });
	glb.checkGlb
		.mockReset()
		.mockResolvedValue({ bytes: GLB, report: {}, text: 'Size: 1 m', png: PNG });
});

describe('runCheck3d', () => {
	it('builds a module, writes its GLB beside it and attaches the sheet', async () => {
		files.set('/proj/assets/crate.js', enc(MODULE));
		const c = ctx();
		const out = await call({ path: 'assets/crate.js' }, c);
		expect(runner.runBuildModule.mock.calls[0][0]).toBe(MODULE);
		expect(files.get('/proj/assets/crate.glb')).toEqual([...GLB]);
		expect(out.result).toBe(['Wrote assets/crate.glb.', 'Size: 1 m', SHEET_NOTE].join('\n'));
		expect(out.thumbDataUrl).toBe(PNG);
		expect(c.pendingImages).toEqual([{ path: 'assets/crate.glb', dataUrl: PNG }]);
	});

	it('points at an animation module beside the build module when it was not passed', async () => {
		files.set('/proj/models/bear/bear.js', enc(MODULE));
		files.set('/proj/models/bear/bear.anim.js', enc('export default () => [];'));
		const still = { bytes: GLB, report: { animations: [] }, text: 'No animation.', png: PNG };
		glb.checkGlb.mockResolvedValue(still);
		const hint =
			'models/bear/bear.anim.js was not passed: add anim: "models/bear/bear.anim.js" to check its clips.';

		expect((await call({ path: 'models/bear/bear.js', spec_height: 1.2 })).result).toContain(hint);
		// Passed, it is no news; with no module beside it there is nothing to point at.
		const passed = await call({ path: 'models/bear/bear.js', anim: 'models/bear/bear.anim.js' });
		expect(passed.result).not.toContain('was not passed');
		files.delete('/proj/models/bear/bear.anim.js');
		expect((await call({ path: 'models/bear/bear.js' })).result).not.toContain('was not passed');
	});

	it('finds an animation module named with _anim or -anim too', async () => {
		files.set('/proj/m/hero.js', enc(MODULE));
		files.set('/proj/m/hero_anim.js', enc('export default () => [];'));
		glb.checkGlb.mockResolvedValue({ bytes: GLB, report: { animations: [] }, text: '', png: PNG });
		expect((await call({ path: 'm/hero.js' })).result).toContain(
			'm/hero_anim.js was not passed: add anim: "m/hero_anim.js"'
		);
	});

	it('takes anim and clip together with out, ground and spec_height', async () => {
		// The 2026-11-04 reports: the five arguments together read as if anim and clip were dropped.
		files.set('/proj/m/bear.js', enc(MODULE));
		files.set('/proj/m/bear.anim.js', enc('export default () => [];'));
		await call({
			path: 'm/bear.js',
			out: 'm/bear.glb',
			ground: true,
			spec_height: 1.2,
			anim: 'm/bear.anim.js',
			clip: 'Walk'
		});
		expect(runner.runBuildModule.mock.calls[0][1]).toMatchObject({
			anim: 'export default () => [];'
		});
		expect(glb.checkGlb.mock.calls[0][1]).toMatchObject({
			clip: 'Walk',
			ground: true,
			specHeight: 1.2
		});
	});

	it('says which vertex colours the runner clamped', async () => {
		files.set('/proj/assets/crate.js', enc(MODULE));
		runner.runBuildModule.mockResolvedValueOnce({
			glb: GLB,
			errors: [],
			missingTracks: [],
			clamped: { count: 7, meshes: ['Lid', 'Plank_1', 'Plank_2', 'Plank_3', 'Plank_4', 'Base'] }
		});
		const out = await call({ path: 'assets/crate.js' });
		expect(out.result).toContain(
			'7 vertex colours outside 0–1 in Lid, Plank_1, Plank_2, Plank_3 and 2 more were clamped (glTF allows only 0–1): keep shading within 0–1.'
		);
	});

	it('passes normalisation and the budget through, and writes what it returns', async () => {
		files.set('/proj/a.js', enc(MODULE));
		glb.checkGlb.mockResolvedValueOnce({
			bytes: NORMALISED,
			report: {},
			text: 'Size: 1 m. Normalised from 2 m.',
			png: PNG,
			normalisedFrom: {}
		});
		await call({ path: 'a.js', out: 'b.glb', height: 1.8, ground: true, max_triangles: 500 });
		expect(glb.checkGlb.mock.calls[0][1]).toEqual({
			height: 1.8,
			ground: true,
			maxTriangles: 500,
			clip: undefined,
			view: undefined,
			specHeight: undefined
		});
		expect(files.get('/proj/b.glb')).toEqual([...NORMALISED]);
	});

	it('reports module errors with their lines and writes nothing', async () => {
		files.set('/proj/a.js', enc(MODULE));
		runner.runBuildModule.mockResolvedValueOnce({
			glb: null,
			errors: [
				{ kind: 'error', message: "Unexpected token ';'", line: 7 },
				{ kind: 'timeout', message: 'Timed out', line: null }
			]
		});
		const out = await call({ path: 'a.js' });
		expect(out.result).toBe(
			[
				'The check failed.',
				"- line 7: Unexpected token ';'",
				'- Timed out',
				'Fix a.js and call check_3d again.'
			].join('\n')
		);
		expect(glb.checkGlb).not.toHaveBeenCalled();
		expect(io.write).not.toHaveBeenCalled();
	});

	it('fails on what the GLB check finds', async () => {
		files.set('/proj/a.js', enc(MODULE));
		glb.checkGlb.mockResolvedValueOnce({ problems: ['The GLB has no meshes.'] });
		const out = await call({ path: 'a.js' });
		expect(out.result).toContain('- The GLB has no meshes.');
		expect(io.write).not.toHaveBeenCalled();
	});

	it('checks a .glb as it is, writing nothing', async () => {
		files.set('/proj/blender.glb', [...GLB]);
		const out = await call({ path: 'blender.glb' });
		expect(runner.runBuildModule).not.toHaveBeenCalled();
		expect(glb.checkGlb.mock.calls[0][0]).toEqual(GLB);
		expect(out.result).toMatch(/^Checked blender\.glb \(nothing written\)\./);
		expect(io.write).not.toHaveBeenCalled();
	});

	it('writes a normalised .glb only to out, never over the original', async () => {
		files.set('/proj/blender.glb', [...GLB]);
		expect((await call({ path: 'blender.glb', height: 2 })).result).toMatch(/Pass out/);
		expect((await call({ path: 'blender.glb', ground: true, out: 'blender.glb' })).result).toMatch(
			/out must not be the file/
		);
		glb.checkGlb.mockResolvedValueOnce({
			bytes: NORMALISED,
			report: {},
			text: 'x',
			png: null,
			normalisedFrom: {}
		});
		const out = await call({ path: 'blender.glb', height: 2, out: 'blender_2m.glb' });
		expect(out.result).toMatch(/^Wrote blender_2m\.glb\./);
		expect(files.get('/proj/blender_2m.glb')).toEqual([...NORMALISED]);
		expect(files.get('/proj/blender.glb')).toEqual([...GLB]);
	});

	it('names the unnamed parts of a .glb into a copy, and says what it named', async () => {
		files.set('/proj/goblin.glb', [...GLB]);
		expect((await call({ path: 'goblin.glb', name: 'Goblin' })).result).toMatch(/Pass out/);
		for (const name of ['', '  ', 'a/b', 'a.b', 7, 'x'.repeat(65)]) {
			const bad = await call({ path: 'goblin.glb', out: 'g.glb', name });
			expect(bad.result).toMatch(/name must be a name/);
		}
		const named = (meshes: string[], materials: string[]) =>
			glb.checkGlb.mockResolvedValueOnce({
				bytes: NORMALISED,
				report: {},
				text: 'x',
				png: null,
				named: { meshes, materials }
			});
		const run = async () =>
			(await call({ path: 'goblin.glb', out: 'g.glb', name: ' Goblin ' })).result.split('\n');
		named(['Goblin'], ['Goblin_mat']);
		expect((await run()).slice(0, 2)).toEqual([
			'Wrote g.glb.',
			'Named mesh Goblin and material Goblin_mat.'
		]);
		expect(glb.checkGlb.mock.calls[0][1]).toMatchObject({ name: 'Goblin' });
		expect(files.get('/proj/g.glb')).toEqual([...NORMALISED]);
		named(['Goblin_1', 'Goblin_2', 'Goblin_3'], []);
		expect((await run())[1]).toBe('Named meshes Goblin_1 to Goblin_3.');
		named([], []);
		expect((await run())[1]).toBe('Nothing to name: every mesh and material has a name already.');
	});

	it('reads the buffers and images a .gltf points at, into the bytes it checks', async () => {
		const gltf = { buffers: [{ uri: 'a.bin' }], images: [{ uri: 'tex/bark%20map.jpg' }] };
		files.set('/proj/m/a.gltf', enc(JSON.stringify(gltf)));
		files.set('/proj/m/a.bin', [1, 2, 3]);
		files.set('/proj/m/tex/bark map.jpg', [0xff, 0xd8]);
		await call({ path: 'm/a.gltf' });
		const sent = JSON.parse(new TextDecoder().decode(glb.checkGlb.mock.calls[0][0]));
		expect(sent.buffers[0].uri).toBe('data:application/octet-stream;base64,AQID');
		expect(sent.images[0].uri).toBe('data:image/jpeg;base64,/9g=');
	});

	it('refuses a .gltf file outside the folder, or a GPU-compressed image', async () => {
		files.set('/proj/a.gltf', enc(JSON.stringify({ buffers: [{ uri: '../secret.bin' }] })));
		expect((await call({ path: 'a.gltf' })).result).toMatch(/must be inside the working folder/);
		files.set('/proj/b.gltf', enc(JSON.stringify({ images: [{ uri: 'bark.ktx2' }] })));
		expect((await call({ path: 'b.gltf' })).result).toMatch(/compressed GPU texture/);
	});

	it('refuses bad arguments', async () => {
		expect((await call({ path: 'a.png' })).result).toMatch(/path must be/);
		expect((await call({ path: 'a.js', height: 0 })).result).toMatch(/height must be/);
		expect((await call({ path: 'a.js', max_triangles: -1 })).result).toMatch(/max_triangles/);
		expect((await call({ path: 'a.js', out: 'a.obj' })).result).toMatch(/out must end in \.glb/);
	});

	it('leaves the sheet out for a model without vision', async () => {
		files.set('/proj/a.js', enc(MODULE));
		const c = ctx({ visionSupported: false });
		const out = await call({ path: 'a.js' }, c);
		expect(c.pendingImages).toEqual([]);
		expect(out.result).not.toContain(SHEET_NOTE);
	});

	it('shows one clip moving when asked, with the motion note', async () => {
		files.set('/proj/a.js', enc(MODULE));
		glb.checkGlb.mockResolvedValueOnce({
			bytes: GLB,
			report: {},
			text: 'Clip Walk: 1.00 s.',
			png: PNG,
			clip: 'Walk'
		});
		const out = await call({ path: 'a.js', clip: ' Walk ' });
		expect(glb.checkGlb.mock.calls[0][1]).toMatchObject({ clip: 'Walk' });
		expect(out.result).toBe(['Wrote a.glb.', 'Clip Walk: 1.00 s.', MOTION_NOTE].join('\n'));
	});

	it('passes clips flags through and names any the GLB has no clip for', async () => {
		files.set('/proj/a.js', enc(MODULE));
		glb.checkGlb.mockResolvedValueOnce({
			bytes: GLB,
			report: { animations: [{ name: 'Hover', duration: 1, tracks: 2 }] },
			text: 'Clip checks:',
			png: null
		});
		const clips = { Hover: { loop: true, airborne: true }, Hovr: { airborne: true } };
		const out = await call({ path: 'a.js', clips });
		expect(glb.checkGlb.mock.calls[0][1]).toMatchObject({ clips });
		expect(out.result).toContain('clips names Hovr, which the GLB has no clip for.');
	});

	it('refuses clips that are not names mapped to loop and airborne', async () => {
		for (const clips of [
			[],
			{ Hover: true },
			{ Hover: { loop: 'yes' } },
			{ Hover: { fly: true } }
		]) {
			expect((await call({ path: 'a.js', clips })).result).toMatch(/clips must map/);
		}
		expect(glb.checkGlb).not.toHaveBeenCalled();
	});

	it('passes clip through for a .glb, writing nothing', async () => {
		files.set('/proj/b.glb', [...GLB]);
		await call({ path: 'b.glb', clip: 'Idle' });
		expect(glb.checkGlb.mock.calls[0][1]).toMatchObject({ clip: 'Idle' });
		expect(io.write).not.toHaveBeenCalled();
	});

	it('asks to fix the argument, not the file, for a clip or part the GLB lacks', async () => {
		files.set('/proj/a.js', enc(MODULE));
		glb.checkGlb.mockResolvedValueOnce({
			problems: ['No clip named Wlak. Clips: Walk.'],
			argument: 'clip'
		});
		expect((await call({ path: 'a.js', clip: 'Wlak' })).result).toBe(
			[
				'The check failed.',
				'- No clip named Wlak. Clips: Walk.',
				'Fix the clip argument and call check_3d again.'
			].join('\n')
		);
	});

	it('shows a part close up when asked, with the close-up note', async () => {
		files.set('/proj/a.js', enc(MODULE));
		glb.checkGlb.mockResolvedValueOnce({
			bytes: GLB,
			report: {},
			text: 'Size: 1 m',
			png: PNG,
			closeUp: 'Helmet'
		});
		const out = await call({ path: 'a.js', view: ' head ', spec_height: 1.8 });
		expect(glb.checkGlb.mock.calls[0][1]).toMatchObject({ view: 'head', specHeight: 1.8 });
		expect(out.result.split('\n').at(-1)).toBe(closeUpNote('Helmet'));
	});

	it('refuses view with clip, a blank view and a bad spec_height', async () => {
		expect((await call({ path: 'a.js', view: 'head', clip: 'Walk' })).result).toMatch(
			/view or clip, not both/
		);
		expect((await call({ path: 'a.js', view: ' ' })).result).toMatch(/view must be/);
		expect((await call({ path: 'a.js', spec_height: -1 })).result).toMatch(/spec_height must be/);
	});

	it('refuses a blank clip', async () => {
		expect((await call({ path: 'a.js', clip: '  ' })).result).toMatch(/clip must be/);
	});

	it('says which tracks name a node the model does not have', async () => {
		files.set('/proj/a.js', enc(MODULE));
		runner.runBuildModule.mockResolvedValueOnce({
			glb: GLB,
			errors: [],
			missingTracks: ['Tail.quaternion', 'Wing_L.position']
		});
		const out = await call({ path: 'a.js' });
		expect(out.result.split('\n')[1]).toBe(
			"Tracks naming a node the model doesn't have (the exporter dropped them, so they do nothing): Tail.quaternion, Wing_L.position."
		);
	});

	it('runs an animation module beside the build module', async () => {
		const ANIM = 'export default () => [];';
		files.set('/proj/m/hero.js', enc(MODULE));
		files.set('/proj/m/hero.anim.js', enc(ANIM));
		const out = await call({ path: 'm/hero.js', anim: 'm/hero.anim.js' });
		expect(runner.runBuildModule.mock.calls[0][0]).toBe(MODULE);
		expect(runner.runBuildModule.mock.calls[0][1]).toMatchObject({ anim: ANIM });
		expect(files.get('/proj/m/hero.glb')).toEqual([...GLB]);
		expect(out.result).toMatch(/^Wrote m\/hero\.glb\./);
	});

	it('names the animation module in its errors, and asks to fix it', async () => {
		files.set('/proj/a.js', enc(MODULE));
		files.set('/proj/a.anim.js', enc(MODULE));
		runner.runBuildModule.mockResolvedValueOnce({
			glb: null,
			errors: [
				{ kind: 'error', message: 'x is not defined', line: 4, file: 'anim' },
				{
					kind: 'error',
					message: 'animate() must return an array of AnimationClip.',
					line: null,
					file: 'anim'
				}
			],
			missingTracks: []
		});
		const out = await call({ path: 'a.js', anim: 'a.anim.js' });
		expect(out.result).toBe(
			[
				'The check failed.',
				'- a.anim.js:4: x is not defined',
				'- a.anim.js: animate() must return an array of AnimationClip.',
				'Fix a.anim.js and call check_3d again.'
			].join('\n')
		);
	});

	it('asks to fix the build module when any error came from it', async () => {
		files.set('/proj/a.js', enc(MODULE));
		files.set('/proj/a.anim.js', enc(MODULE));
		runner.runBuildModule.mockResolvedValueOnce({
			glb: null,
			errors: [
				{ kind: 'error', message: 'bad', line: 2, file: 'build' },
				{ kind: 'error', message: 'worse', line: 5, file: 'anim' }
			],
			missingTracks: []
		});
		const out = await call({ path: 'a.js', anim: 'a.anim.js' });
		expect(out.result).toContain('- line 2: bad\n- a.anim.js:5: worse\nFix a.js and call');
	});

	it('refuses an animation module it cannot use', async () => {
		files.set('/proj/a.js', enc(MODULE));
		expect((await call({ path: 'a.js', anim: 'a.json' })).result).toMatch(
			/anim must be a \.js or \.mjs module/
		);
		expect((await call({ path: 'a.js', anim: 'a.js' })).result).toMatch(/different file/);
		expect((await call({ path: 'a.js', anim: 'missing.anim.js' })).result).toMatch(
			/Could not read missing\.anim\.js/
		);
		expect(runner.runBuildModule).not.toHaveBeenCalled();
	});

	describe('anim with a .glb', () => {
		const clip = (track: string) => {
			const times = [0, 1];
			const values = track.endsWith('.quaternion') ? [0, 0, 0, 1, 0, 0, 0, 1] : [0, 1];
			const type = track.endsWith('.quaternion') ? 'quaternion' : 'number';
			return { name: 'Wave', duration: 1, tracks: [{ name: track, times, values, type }] };
		};
		const model = () => [
			...new TextEncoder().encode(
				JSON.stringify({
					asset: { version: '2.0' },
					scene: 0,
					scenes: [{ nodes: [0] }],
					nodes: [{ name: 'mixamorig:Arm' }]
				})
			)
		];
		const ran = (clips: unknown[], over = {}) =>
			runner.runBuildModule.mockResolvedValue({
				glb: null,
				clips,
				errors: [],
				missingTracks: [],
				...over
			});

		beforeEach(() => {
			files.set('/proj/a.glb', model());
			files.set('/proj/a.anim.js', enc('export default () => [];'));
		});

		it('runs the module on the model and writes a copy with its clips', async () => {
			ran([clip('mixamorigArm.quaternion')]);
			const out = await call({ path: 'a.glb', anim: 'a.anim.js', out: 'b.glb' });
			expect(out.result).toMatch(/^Wrote b\.glb\./);
			const opts = runner.runBuildModule.mock.calls[0][1];
			expect(opts.anim).toContain('export default');
			expect(opts.model).toEqual(expect.any(String));
			const json = readGltf(glb.checkGlb.mock.calls[0][0])!.json;
			expect(json.animations).toMatchObject([
				{ name: 'Wave', channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }] }
			]);
		});

		it('writes nothing without out', async () => {
			ran([clip('mixamorigArm.quaternion')]);
			expect((await call({ path: 'a.glb', anim: 'a.anim.js' })).result).toMatch(
				/^Checked a\.glb \(nothing written\)/
			);
			expect(io.write).not.toHaveBeenCalled();
		});

		it('says which file to fix: no clips, a track no .glb holds, or an error', async () => {
			ran([]);
			expect((await call({ path: 'a.glb', anim: 'a.anim.js' })).result).toContain(
				'animate() returned no clips.\nFix a.anim.js'
			);
			ran([clip('mixamorigArm.visible')]);
			expect((await call({ path: 'a.glb', anim: 'a.anim.js' })).result).toContain(
				'can go into a .glb, not mixamorigArm.visible'
			);
			ran([], { errors: [{ kind: 'error', message: 'bad', line: 2, file: 'anim' }] });
			expect((await call({ path: 'a.glb', anim: 'a.anim.js' })).result).toContain(
				'- a.anim.js:2: bad\nFix a.anim.js'
			);
		});
	});

	it('passes bend on, and refuses it beside clip or view', async () => {
		files.set('/proj/a.glb', [...GLB]);
		glb.checkGlb.mockResolvedValue({
			bytes: GLB,
			report: {},
			text: 'Size: 1 m',
			png: PNG,
			bend: { skeleton: 'humanoid', bones: 2, boneNames: [], poses: [], warnings: [] }
		});
		expect((await call({ path: 'a.glb', bend: true })).result).toContain(BEND_NOTE);
		expect(glb.checkGlb.mock.calls[0][1]).toMatchObject({ bend: true });
		expect((await call({ path: 'a.glb', bend: true, clip: 'Walk' })).result).toMatch(
			/bend, view or clip, one at a time/
		);
		expect((await call({ path: 'a.glb', bend: 'yes' })).result).toMatch(/bend must be true/);
	});

	describe('kit.texture', () => {
		const PNG_BYTES = [137, 80, 78, 71];
		const uses = (...paths: string[]) =>
			`export default (T, kit) => { ${paths.map((p) => `kit.texture('${p}');`).join(' ')} };`;

		it('reads the PNGs from beside the module, from both modules, keyed as written', async () => {
			files.set('/proj/m/crate.js', enc(uses('tex/wood.png')));
			files.set('/proj/m/crate.anim.js', enc(uses('../shared/metal.png', 'tex/wood.png')));
			files.set('/proj/m/tex/wood.png', PNG_BYTES);
			files.set('/proj/shared/metal.png', [1, 2, 3]);
			await call({ path: 'm/crate.js', anim: 'm/crate.anim.js' });
			expect(runner.runBuildModule.mock.calls[0][1].textures).toEqual({
				'tex/wood.png': 'data:image/png;base64,iVBORw==',
				'../shared/metal.png': 'data:image/png;base64,AQID'
			});
		});

		it('passes no textures when the module names none', async () => {
			files.set('/proj/a.js', enc(MODULE));
			await call({ path: 'a.js' });
			expect(runner.runBuildModule.mock.calls[0][1].textures).toEqual({});
		});

		it('refuses a PNG outside the working folder', async () => {
			files.set('/proj/m/a.js', enc(uses('../../secret.png')));
			const out = await call({ path: 'm/a.js' });
			expect(out.result).toMatch(/must be inside the working folder/);
			expect(runner.runBuildModule).not.toHaveBeenCalled();
		});

		it('refuses an absolute path, and an absolute module climbing out', async () => {
			files.set('/proj/a.js', enc(uses('/etc/x.png')));
			expect((await call({ path: 'a.js' })).result).toMatch(/inside the working folder/);
			files.set('/proj/b.js', enc(uses('../x.png')));
			expect((await call({ path: '/proj/b.js' })).result).toMatch(/inside the working folder/);
		});

		it('reads JPEG and WebP with their own types, and refuses other files', async () => {
			files.set('/proj/a.js', enc(uses('bark.jpg', 'leaf.webp')));
			files.set('/proj/bark.jpg', [0xff, 0xd8]);
			files.set('/proj/leaf.webp', [0x52, 0x49]);
			await call({ path: 'a.js' });
			const sent = runner.runBuildModule.mock.calls[0][1].textures;
			expect(sent['bark.jpg']).toMatch(/^data:image\/jpeg;base64,/);
			expect(sent['leaf.webp']).toMatch(/^data:image\/webp;base64,/);
			files.set('/proj/a.js', enc(uses('bark.ktx2')));
			expect((await call({ path: 'a.js' })).result).toMatch(/only \.png, \.jpg and \.webp files/);
		});

		it('refuses a PNG over the size limit', async () => {
			files.set('/proj/a.js', enc(uses('big.png')));
			files.set('/proj/big.png', new Array(4 * 1024 * 1024 + 1).fill(0));
			expect((await call({ path: 'a.js' })).result).toMatch(/over 4 MB/);
			expect(runner.runBuildModule).not.toHaveBeenCalled();
		});

		it('refuses more than sixteen images', async () => {
			const names = Array.from({ length: 17 }, (_, i) => `t${i}.png`);
			files.set('/proj/a.js', enc(uses(...names)));
			expect((await call({ path: 'a.js' })).result).toMatch(/names 17 images; use at most 16/);
		});

		it('says which PNG it could not read', async () => {
			files.set('/proj/m/a.js', enc(uses('bark.png')));
			expect((await call({ path: 'm/a.js' })).result).toMatch(/Could not read m\/bark\.png/);
		});
	});
});

describe('runCheck3d’s lighting argument', () => {
	it('passes lighting to the check, and refuses one it does not know', async () => {
		files.set('/proj/a.js', enc(MODULE));
		await call({ path: 'a.js', lighting: 'model' });
		expect(glb.checkGlb.mock.calls[0][1]).toMatchObject({ lighting: 'model' });
		const bad = await call({ path: 'a.js', lighting: 'torchlight' });
		expect(bad.result).toBe(JSON.stringify({ error: 'lighting must be "studio" or "model".' }));
	});
});

describe('runCheck3d’s ok', () => {
	const clean = {
		bytes: GLB,
		report: {},
		text: 'Size: 1 m',
		png: PNG,
		invalid: [],
		clipProblems: []
	};

	beforeEach(() => {
		files.set('/proj/a.js', enc(MODULE));
		glb.checkGlb.mockResolvedValue(clean);
	});

	it('is true for a clean check', async () => {
		const reply = await runCheck3d({ path: 'a.js' }, host(ctx()));
		expect(reply).toMatchObject({ ok: true, problems: [], png: PNG });
		expect(files.get('/proj/a.glb')).toEqual([...GLB]);
	});

	it('is false when the module throws, with its line', async () => {
		runner.runBuildModule.mockResolvedValue({
			glb: null,
			errors: [{ kind: 'error', message: 'x is not defined', line: 3, file: 'build' }],
			missingTracks: []
		});
		const reply = await runCheck3d({ path: 'a.js' }, host(ctx()));
		expect(reply).toMatchObject({ ok: false, problems: ['- line 3: x is not defined'] });
	});

	it('is false when the GLB check fails', async () => {
		glb.checkGlb.mockResolvedValue({ problems: ['The GLB has no meshes.'] });
		const reply = await runCheck3d({ path: 'a.js' }, host(ctx()));
		expect(reply).toMatchObject({ ok: false, problems: ['- The GLB has no meshes.'] });
	});

	it('is false for validator lines, clip problems and dropped tracks', async () => {
		glb.checkGlb.mockResolvedValue({
			...clean,
			invalid: ['- ACCESSOR_MAX_MISMATCH (2): in Body'],
			clipProblems: ['Clip "Walk": off the floor by 4 cm at 0.5 s.']
		});
		runner.runBuildModule.mockResolvedValue({ glb: GLB, errors: [], missingTracks: ['Tail'] });
		const reply = await runCheck3d({ path: 'a.js' }, host(ctx()));
		if ('error' in reply) throw new Error(reply.error);
		expect(reply.ok).toBe(false);
		expect(reply.problems).toHaveLength(3);
		expect(reply.problems[2]).toBe('- Clip "Walk": off the floor by 4 cm at 0.5 s.');
	});
});

describe('runCheck3d native Three.js mode (glb: false)', () => {
	const nativeChecked = {
		report: { animations: [] },
		text: 'Size: 1.00 × 2.00 × 1.00 m',
		png: 'native-png',
		clipProblems: []
	};

	beforeEach(() => files.set('/proj/a.js', enc(MODULE)));

	it('inspects directly without writing a .glb or calling checkGlb', async () => {
		runner.runBuildModule.mockResolvedValue({
			glb: null,
			checked: nativeChecked,
			errors: [],
			missingTracks: [],
			clamped: null
		});
		const c = ctx();
		const reply = await runCheck3d({ path: 'a.js', glb: false, export: 'createHero' }, host(c));
		expect(reply).toMatchObject({ ok: true, problems: [], png: 'native-png' });
		if ('error' in reply) throw new Error(reply.error);
		expect(reply.text.split('\n')[0]).toBe('Checked a.js (native Three.js, no GLB written).');
		expect(files.has('/proj/a.glb')).toBe(false);
		expect(glb.checkGlb).not.toHaveBeenCalled();
		expect(c.pendingImages.map((i) => i.path)).toEqual(['a.js']);
		expect(runner.runBuildModule).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ exportName: 'createHero', inspect: expect.any(Object) })
		);
	});

	it('passes lighting to the frame', async () => {
		runner.runBuildModule.mockResolvedValue({
			glb: null,
			checked: nativeChecked,
			errors: [],
			missingTracks: [],
			clamped: null
		});
		await runCheck3d({ path: 'a.js', glb: false, lighting: 'model' }, host(ctx()));
		expect(runner.runBuildModule.mock.calls[0][1].inspect).toMatchObject({ lighting: 'model' });
	});

	it('rejects invalid argument combinations with glb: false or export', async () => {
		const h = host(ctx());
		expect(await runCheck3d({ path: 'a.js', glb: false, out: 'a.glb' }, h)).toEqual({
			error: 'Pass either out or glb: false, not both.'
		});
		expect(await runCheck3d({ path: 'a.js', glb: false, ground: true }, h)).toEqual({
			error:
				'height and ground only apply when writing a .glb; with glb: false, scale or ground the object in your module.'
		});
		expect(await runCheck3d({ path: 'a.js', glb: false, name: 'Hero' }, h)).toEqual({
			error:
				'name only applies when writing a .glb; with glb: false, name the meshes in your module.'
		});
		expect(await runCheck3d({ path: 'a.glb', glb: false }, h)).toEqual({
			error: 'glb: false works only with a .js or .mjs module.'
		});
		expect(await runCheck3d({ path: 'a.glb', export: 'hero' }, h)).toEqual({
			error: 'export works only with a .js or .mjs module.'
		});
	});

	it('reads relative imports and passes them to the frame under @hx/', async () => {
		files.set(
			'/proj/src/hero.mjs',
			enc("import { STEEL } from './palette';\nexport const hero = STEEL;\n")
		);
		files.set('/proj/src/palette.js', enc('export const STEEL = 1;\n'));
		await runCheck3d({ path: 'src/hero.mjs' }, host(ctx()));
		const [source, opts] = runner.runBuildModule.mock.calls[0];
		expect(source).toContain("from '@hx/src/palette.js'");
		expect(opts).toMatchObject({
			entryKey: '@hx/src/hero.mjs',
			modules: { '@hx/src/palette.js': 'export const STEEL = 1;\n' }
		});
	});
});

describe('runCheck3d with history', () => {
	const part = (x: number) => ({ name: 'Body', min: [x, 0, 0], max: [x + 1, 1, 1], triangles: 12 });
	const report = (x: number, hash: string) => ({
		hash,
		triangles: 12,
		height: 1,
		bounds: { size: [1, 1, 1] },
		parts: [part(x)],
		animations: []
	});
	const checked = (x: number, hash: string, extra = {}) => ({
		bytes: GLB,
		png: null,
		invalid: [],
		clipProblems: [],
		report: report(x, hash),
		text: 'FULL',
		brief: 'BRIEF',
		...extra
	});
	const marker = '\n[check_3d state] ';

	beforeEach(() => files.set('/proj/a.js', enc(MODULE)));

	async function check(args: Record<string, unknown>) {
		const reply = await runCheck3d(args, host(ctx()));
		if ('error' in reply) throw new Error(reply.error);
		return reply;
	}

	it('gives the brief report on a clean pass, and the snapshot back when asked', async () => {
		glb.checkGlb.mockResolvedValue(checked(0, 'a'));
		const reply = await check({ path: 'a.js', __haruspex_last_check: null });
		const [text, state] = reply.text.split(marker);
		expect(text).toBe('Wrote a.glb.\nBRIEF');
		expect(JSON.parse(state)).toMatchObject({ v: 1, hash: 'a', triangles: 12 });
	});

	it('keeps the full report when something fails', async () => {
		glb.checkGlb.mockResolvedValue(
			checked(0, 'a', { clipProblems: ['Clip "Walk": off the floor by 4 cm at 0.5 s.'] })
		);
		const reply = await check({ path: 'a.js' });
		expect(reply.text.split('\n').slice(0, 2)).toEqual(['Wrote a.glb.', 'FULL']);
	});

	it('says what changed since the last check, after the first line', async () => {
		glb.checkGlb.mockResolvedValue(checked(0, 'a'));
		const first = await check({ path: 'a.js', __haruspex_last_check: null });
		const last = JSON.parse(first.text.split(marker)[1]);
		glb.checkGlb.mockResolvedValue(checked(0.5, 'b'));
		const moved = await check({ path: 'a.js', __haruspex_last_check: last });
		expect(moved.text.split('\n').slice(0, 3)).toEqual([
			'Wrote a.glb.',
			'Since the last check: moved Body (50 cm).',
			'BRIEF'
		]);
		glb.checkGlb.mockResolvedValue(checked(0, 'a'));
		const same = await check({ path: 'a.js', __haruspex_last_check: last });
		expect(same.text.split('\n')[1]).toBe('Nothing changed since the last check.');
	});

	it('sends no snapshot without the history argument, or when the build fails', async () => {
		glb.checkGlb.mockResolvedValue(checked(0, 'a'));
		expect((await check({ path: 'a.js' })).text).not.toContain(marker);
		runner.runBuildModule.mockResolvedValue({
			glb: null,
			errors: [{ kind: 'error', message: 'x is not defined', line: 3, file: 'build' }],
			missingTracks: []
		});
		const failed = await check({ path: 'a.js', __haruspex_last_check: null });
		expect(failed.text).not.toContain(marker);
	});
});
