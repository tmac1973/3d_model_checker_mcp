/**
 * The built server, end to end: a real MCP client over stdio, a real
 * Chromium, real models. Run `npm run build` first.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI = join(import.meta.dirname, '..', 'dist', 'cli.js');

const FLASK = `export default function build(THREE) {
  const asset = new THREE.Group();
  const pts = [[0, 0], [0.12, 0.02], [0.15, 0.1], [0.05, 0.22], [0.04, 0.3]].map(([x, y]) => new THREE.Vector2(x, y));
  const flask = new THREE.Mesh(new THREE.LatheGeometry(pts, 10), new THREE.MeshStandardMaterial());
  flask.name = 'Flask';
  asset.add(flask);
  return asset;
}
`;

/** A 2 × 2 PNG, so a texture has something real to decode: RGB, or RGBA with no alpha at all. */
function png(clear = false): Buffer {
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const out = Buffer.alloc(12 + data.length);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc32(body), 8 + data.length);
		return out;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(2, 0);
	header.writeUInt32BE(2, 4);
	header.set([8, clear ? 6 : 2, 0, 0, 0], 8);
	const [a, b] = [
		[200, 120, 40],
		[90, 60, 20]
	].map((c) => (clear ? [...c, 1] : c));
	const rows = Buffer.from([0, ...a, ...b, 0, ...b, ...a]);
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk('IHDR', header),
		chunk('IDAT', deflateSync(rows)),
		chunk('IEND', Buffer.alloc(0))
	]);
}

/**
 * A one-triangle GLB whose vertex colours are 1.2, written by hand so nothing
 * clamps them. The glTF validator reports each one as out of range.
 */
function brightTriangle(): Buffer {
	const bin = Buffer.from(
		new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, ...Array(9).fill(1.2)]).buffer
	);
	const gltf = {
		asset: { version: '2.0' },
		scene: 0,
		scenes: [{ nodes: [0] }],
		nodes: [{ name: 'Shard', mesh: 0 }],
		meshes: [{ name: 'Shard', primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 } }] }],
		buffers: [{ byteLength: bin.length }],
		bufferViews: [
			{ buffer: 0, byteOffset: 0, byteLength: 36 },
			{ buffer: 0, byteOffset: 36, byteLength: 36 }
		],
		accessors: [
			{
				bufferView: 0,
				componentType: 5126,
				count: 3,
				type: 'VEC3',
				min: [0, 0, 0],
				max: [1, 1, 0]
			},
			{ bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' }
		]
	};
	let json = Buffer.from(JSON.stringify(gltf));
	json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
	const chunk = (type: number, data: Buffer) => {
		const head = Buffer.alloc(8);
		head.writeUInt32LE(data.length, 0);
		head.writeUInt32LE(type, 4);
		return Buffer.concat([head, data]);
	};
	const body = Buffer.concat([chunk(0x4e4f534a, json), chunk(0x004e4942, bin)]);
	const header = Buffer.alloc(12);
	header.write('glTF', 0, 'latin1');
	header.writeUInt32LE(2, 4);
	header.writeUInt32LE(12 + body.length, 8);
	return Buffer.concat([header, body]);
}

/**
 * A one-triangle .gltf as exporters write one: its buffer in leaf.bin and its
 * colour map in tex/wood.png, both beside it.
 */
function leafGltf(): { gltf: string; bin: Buffer } {
	const bin = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1]).buffer);
	const gltf = {
		asset: { version: '2.0' },
		scene: 0,
		scenes: [{ nodes: [0] }],
		nodes: [{ name: 'Leaf', mesh: 0 }],
		meshes: [
			{ name: 'Leaf', primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }
		],
		materials: [{ name: 'Bark', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
		textures: [{ source: 0 }],
		images: [{ uri: 'tex/wood.png' }],
		buffers: [{ uri: 'leaf.bin', byteLength: bin.length }],
		bufferViews: [
			{ buffer: 0, byteOffset: 0, byteLength: 36 },
			{ buffer: 0, byteOffset: 36, byteLength: 24 }
		],
		accessors: [
			{
				bufferView: 0,
				componentType: 5126,
				count: 3,
				type: 'VEC3',
				min: [0, 0, 0],
				max: [1, 1, 0]
			},
			{ bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' }
		]
	};
	return { gltf: JSON.stringify(gltf), bin };
}

/** A post of two bones, skinned half and half: the smallest rig. */
const POST = `export default function build(THREE) {
  const geo = new THREE.CylinderGeometry(0.1, 0.1, 2, 8, 8).translate(0, 1, 0);
  const pos = geo.getAttribute('position');
  const index = [], weight = [];
  for (let i = 0; i < pos.count; i++) { index.push(pos.getY(i) > 1 ? 1 : 0, 0, 0, 0); weight.push(1, 0, 0, 0); }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4));
  const low = new THREE.Bone(); low.name = 'Low';
  const high = new THREE.Bone(); high.name = 'High'; high.position.y = 1;
  low.add(high);
  const material = new THREE.MeshStandardMaterial(); material.name = 'Wood';
  const mesh = new THREE.SkinnedMesh(geo, material); mesh.name = 'Post';
  const root = new THREE.Group(); root.add(low, mesh); root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton([low, high]));
  return root;
}
`;

const NOD = `export default function animate(THREE, object) {
  const bone = object.getObjectByName('High');
  if (!bone.isBone) throw new Error('no bone');
  const q = (a) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), a).toArray();
  return [new THREE.AnimationClip('Nod', 0.4, [
    new THREE.QuaternionKeyframeTrack('High.quaternion', [0, 0.2, 0.4], [...q(0), ...q(0.5), ...q(0)])
  ])];
}
`;

/**
 * A game-style module: imports three, a bundled addon and a file beside it,
 * uses a toon material and points, and exports one named function.
 */
const HERO = `import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { toon } from './materials';

export function createHero() {
  const hero = new THREE.Group();
  const body = new THREE.Mesh(new RoundedBoxGeometry(0.6, 1.6, 0.4, 2, 0.05), toon(0x3366cc));
  body.name = 'Body';
  body.position.y = 0.8;
  const points = [new THREE.Vector3(0, 1.8, 0), new THREE.Vector3(0.2, 1.9, 0)];
  const sparks = new THREE.Points(new THREE.BufferGeometry().setFromPoints(points), new THREE.PointsMaterial({ size: 0.05 }));
  sparks.name = 'Sparks';
  hero.add(body, sparks);
  return hero;
}
`;

const MODULES: Record<string, string> = {
	'game/hero.mjs': HERO,
	'game/materials.js': `import * as THREE from 'three';\nexport const toon = (color) => new THREE.MeshToonMaterial({ color });\n`,
	'game/physics.mjs': `import * as CANNON from 'cannon-es';\nexport default () => CANNON;\n`,
	'game/crash.mjs': `import { boom } from './boom.js';\nexport default function build() {\n  return boom();\n}\n`,
	'game/boom.js': `export function boom() {\n  return missingThing.make();\n}\n`,
	'flask.js': FLASK,
	'again.js': FLASK,
	'grow.js': FLASK,
	'throws.js': `export default function build(THREE) {\n  const a = 1;\n  missing.call();\n}\n`,
	'net.js': `export default async function build(THREE) {\n  await fetch('https://example.com/');\n  return new THREE.Group();\n}\n`,
	// The host's bindings: across the sandbox's origin, and on its own window.
	'parent.js': `export default async function build() {\n  return parent.__check3dRead('flask.js');\n}\n`,
	'own.js': `export default async function build() {\n  await window.__check3dRead('flask.js');\n}\n`,
	'loop.js': `export default function build() {\n  while (true) {}\n}\n`,
	'stone.js': `export default function build(THREE, kit) {\n  const mat = new THREE.MeshStandardMaterial({ map: kit.texture('tex/wood.png'), normalMap: kit.texture('tex/wood.png') });\n  mat.name = 'Stone';\n  const wall = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.2), mat);\n  wall.name = 'Wall';\n  return wall;\n}\n`,
	'game/props.mjs': `import * as THREE from 'three';\nexport function createProps() {\n  const helm = new THREE.Mesh(new THREE.SphereGeometry(0.3, 24, 12), new THREE.MeshStandardMaterial({ metalness: 1, roughness: 0.3 }));\n  helm.name = 'Helm';\n  helm.position.y = 0.3;\n  const g = new THREE.Group();\n  g.add(helm);\n  return g;\n}\n`,
	'game/crypt.mjs': `import * as THREE from 'three';\nimport { createProps } from './props.mjs';\nexport function createCrypt() {\n  const g = createProps();\n  const torch = new THREE.PointLight(0xff9a40, 4, 4);\n  torch.position.set(-1, 1, 0.6);\n  g.add(torch);\n  return g;\n}\n`,
	'kit.mjs': `import * as THREE from 'three';\nexport function createRoomKit() {\n  const mat = new THREE.MeshStandardMaterial();\n  const floor = new THREE.Mesh(new THREE.BoxGeometry(30, 0.2, 10), mat);\n  floor.name = 'Floor';\n  const stairs = new THREE.Group();\n  stairs.name = 'Stairs';\n  for (let i = 0; i < 4; i++) {\n    const step = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.2, 0.3), mat);\n    step.name = 'Step' + i;\n    step.position.set(0, 0.2 + i * 0.2, i * 0.3);\n    stairs.add(step);\n  }\n  stairs.position.x = 8;\n  const g = new THREE.Group();\n  g.add(floor, stairs);\n  return g;\n}\n`,
	'crate.js': `export default function build(THREE, kit) {\n  const map = kit.texture('tex/wood.png');\n  const crate = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ map }));\n  crate.name = 'Crate';\n  return crate;\n}\n`
};

let base: string;
let root: string;
let client: Client;

beforeAll(async () => {
	if (!existsSync(CLI)) throw new Error('Run `npm run build` before this test.');
	base = mkdtempSync(join(tmpdir(), 'check-3d-server-'));
	root = join(base, 'root');
	mkdirSync(root);
	for (const [name, source] of Object.entries(MODULES)) {
		mkdirSync(dirname(join(root, name)), { recursive: true });
		writeFileSync(join(root, name), source);
	}
	mkdirSync(join(root, 'tex'));
	writeFileSync(join(root, 'tex', 'wood.png'), png());
	writeFileSync(join(root, 'tex', 'clear.png'), png(true));
	writeFileSync(join(root, 'post.js'), POST);
	writeFileSync(join(root, 'nod.js'), NOD);
	writeFileSync(join(root, 'bright.glb'), brightTriangle());
	const leaf = leafGltf();
	writeFileSync(join(root, 'leaf.gltf'), leaf.gltf);
	writeFileSync(join(root, 'leaf.bin'), leaf.bin);
	writeFileSync(
		join(root, 'ghost.gltf'),
		leaf.gltf.replace('wood.png', 'clear.png').replaceAll(/"name":"(Leaf|Bark)",/g, '')
	);
	writeFileSync(join(base, 'outside.js'), FLASK);
	client = new Client({ name: 'test', version: '0' });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [CLI, '--root', root],
			env: { ...process.env, CHECK_3D_TIMEOUT_MS: '8000' } as Record<string, string>,
			stderr: 'inherit'
		})
	);
});

afterAll(async () => {
	await client?.close();
	rmSync(base, { recursive: true, force: true });
});

async function call(args: Record<string, unknown>) {
	const r = (await client.callTool({ name: 'check_3d', arguments: args }, undefined, {
		timeout: 60_000
	})) as CallToolResult;
	const text = r.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
	const images = r.content.filter((c) => c.type === 'image');
	return { isError: !!r.isError, text, images };
}

describe('check_3d over MCP', () => {
	it('lists one tool with the shared schema', async () => {
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name)).toEqual(['check_3d']);
		expect(Object.keys(tools[0].inputSchema.properties ?? {})).toContain('clips');
	});

	it('builds a module, writes its GLB and returns the sheet', async () => {
		const r = await call({ path: 'flask.js' });
		expect(r.isError).toBe(false);
		expect(r.text).toMatch(/^Wrote flask\.glb\./);
		expect(r.text).toContain('1 meshes');
		expect(r.images).toHaveLength(1);
		expect(r.images[0]).toMatchObject({ mimeType: 'image/png' });
		expect(readFileSync(join(root, 'flask.glb')).subarray(0, 4).toString()).toBe('glTF');
	});

	it('decodes a PNG the module names and embeds it in the GLB', async () => {
		const r = await call({ path: 'crate.js' });
		expect(r.text).toMatch(/^Wrote crate\.glb\./);
		expect(readFileSync(join(root, 'crate.glb')).toString('latin1')).toContain('image/png');
	});

	it('warns of a normal map left in sRGB in a native module', async () => {
		const r = await call({ path: 'stone.js', glb: false });
		expect(r.isError).toBe(false);
		expect(r.text).toContain("Material 'Stone' has its normal map in sRGB");
	});

	it('reads the buffer and image a .gltf keeps beside it', async () => {
		const r = await call({ path: 'leaf.gltf', height: 1, out: 'leaf.glb' });
		expect(r.isError).toBe(false);
		expect(r.text).toMatch(/^Wrote leaf\.glb\./);
		expect(readFileSync(join(root, 'leaf.glb')).toString('latin1')).toContain('image/png');
	});

	it('scales, grounds and names a generated model without touching its texture', async () => {
		const r = await call({
			path: 'ghost.gltf',
			height: 2,
			ground: true,
			name: 'Ghost',
			out: 'ghost.glb'
		});
		expect(r.isError).toBe(false);
		expect(r.text).toMatch(/^Wrote ghost\.glb\.\nNamed mesh Ghost and material Ghost_mat\./);
		expect(r.text).toContain('2.00 × 2.00 × 0.00 m');
		expect(r.text).not.toContain('no name');
		expect(r.text).not.toContain('glTF validation');
		expect(r.text).toContain(
			"Material 'Ghost_mat' is opaque, but its colour map is see-through over 100%"
		);
		// A canvas would round the colour under alpha 1 to 0 or 255.
		const image = readFileSync(join(root, 'tex', 'clear.png'));
		expect(readFileSync(join(root, 'ghost.glb')).includes(image)).toBe(true);
	});

	it('bends a rigged .glb, and animates it from a module into a copy', async () => {
		const made = await call({ path: 'post.js' });
		expect(made.text).toContain('Rigged with 2 bones and no clips: pass bend: true');
		expect(made.text).toContain('Bones: Low, High.');
		const bent = await call({ path: 'post.glb', bend: true });
		expect(bent.text).toContain('Bend test: a skeleton of 2 bones, in 1 pose.');
		expect(bent.text).toContain('Bones: Low, High.');
		expect(bent.images).toHaveLength(1);
		const nod = await call({ path: 'post.glb', anim: 'nod.js', out: 'nodding.glb' });
		expect(nod.text).toMatch(/^Wrote nodding\.glb\./);
		// The exporter places the bones by matrix, which a clip may not move.
		expect(nod.text).not.toContain('glTF validation');
		const shown = await call({ path: 'nodding.glb', clip: 'Nod' });
		expect(shown.text).toContain('Clip Nod: 0.40 s, 1 tracks.');
		const again = await call({ path: 'nodding.glb', anim: 'nod.js' });
		expect(again.text).toContain('Clip "Nod" is in the model already');
		const still = await call({ path: 'flask.js', bend: true });
		expect(still.text).toMatch(/bend needs a model skinned to bones/);
	});

	it("lights the sheet by the model's own lights, and says when it has none", async () => {
		const lit = await call({ path: 'game/crypt.mjs', glb: false, lighting: 'model' });
		expect(lit.isError).toBe(false);
		expect(lit.images).toHaveLength(1);
		const dark = await call({ path: 'game/props.mjs', glb: false, lighting: 'model' });
		expect(dark.text).toMatch(/has none[\s\S]*Fix the lighting argument/);
	});

	it('returns the result as data too, with each part', async () => {
		const r = (await client.callTool(
			{ name: 'check_3d', arguments: { path: 'game/hero.mjs', glb: false } },
			undefined,
			{
				timeout: 60_000
			}
		)) as CallToolResult;
		expect(r.structuredContent).toMatchObject({
			ok: true,
			problems: [],
			model: { meshes: 1, parts: [expect.objectContaining({ name: 'Body' })] }
		});
		const failed = (await client.callTool(
			{ name: 'check_3d', arguments: { path: 'throws.js' } },
			undefined,
			{
				timeout: 60_000
			}
		)) as CallToolResult;
		expect(failed.structuredContent).toMatchObject({ ok: false });
		expect((failed.structuredContent as { problems: string[] }).problems[0]).toMatch(/missing/);
	});

	it('measures the part a close-up shows, in the text and the data', async () => {
		const r = (await client.callTool(
			{ name: 'check_3d', arguments: { path: 'kit.mjs', glb: false, view: 'Stairs' } },
			undefined,
			{ timeout: 60_000 }
		)) as CallToolResult;
		const text = r.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
		expect(text).toContain('Close-up of Stairs: 1.20 × 0.80 × 1.20 m (x × y × z), 48 triangles');
		expect(r.structuredContent).toMatchObject({
			model: { view: { name: 'Stairs', size: [1.2, 0.8, 1.2], triangles: 48 } }
		});
	});

	it('checks a .glb without writing it', async () => {
		const r = await call({ path: 'flask.glb' });
		expect(r.text).toMatch(/^Checked flask\.glb \(nothing written\)\./);
	});

	it('runs the glTF validator in the page', async () => {
		const r = await call({ path: 'bright.glb' });
		expect(r.text).toContain('glTF validation');
		expect(r.text).toContain('Vertex colour values outside 0–1 ×9 in Shard');
	});

	it('checks a native Three.js module with imports, writing no GLB', async () => {
		const r = await call({ path: 'game/hero.mjs', glb: false });
		expect(r.isError).toBe(false);
		expect(r.text).toMatch(/^Checked game\/hero\.mjs \(native Three\.js, no GLB written\)\./);
		expect(r.text).toContain('1 meshes');
		expect(r.text).not.toContain('glTF validation');
		expect(r.text).not.toContain('no name');
		expect(r.images).toHaveLength(1);
		expect(existsSync(join(root, 'game', 'hero.glb'))).toBe(false);
	});

	it("exports a module's sole named export to a GLB", async () => {
		const r = await call({ path: 'game/hero.mjs', out: 'game/hero-export.glb' });
		expect(r.isError).toBe(false);
		expect(r.text).toMatch(/^Wrote game\/hero-export\.glb\./);
		expect(
			readFileSync(join(root, 'game', 'hero-export.glb'))
				.subarray(0, 4)
				.toString()
		).toBe('glTF');
	});

	it('refuses an import it cannot supply', async () => {
		const r = await call({ path: 'game/physics.mjs', glb: false });
		expect(r.isError).toBe(true);
		expect(r.text).toContain('imports "cannon-es"');
	});

	it('names the imported file and line an error came from', async () => {
		const r = await call({ path: 'game/crash.mjs', glb: false });
		expect(r.text).toContain('The check failed.');
		expect(r.text).toMatch(/game\/boom\.js:2: .*missingThing/);
	});

	it("names the line of the module's error", async () => {
		const r = await call({ path: 'throws.js' });
		expect(r.text).toContain('The check failed.');
		expect(r.text).toMatch(/line 3: .*missing/);
	});

	it('gives a module no network', async () => {
		const r = await call({ path: 'net.js' });
		expect(r.text).toContain('The check failed.');
		expect(r.text).toMatch(/Failed to fetch/);
	});

	it("keeps a module away from the host's files", async () => {
		const across = await call({ path: 'parent.js' });
		expect(across.text).toMatch(/cross-origin/);
		const own = await call({ path: 'own.js' });
		expect(own.text).toContain('- Refused.');
	});

	it('reads and writes nothing outside the root', async () => {
		const read = await call({ path: '../outside.js' });
		expect(read).toMatchObject({ isError: true });
		expect(read.text).toMatch(/outside/);
		const write = await call({ path: 'flask.js', out: '../escape.glb' });
		expect(write).toMatchObject({ isError: true });
		expect(existsSync(join(base, 'escape.glb'))).toBe(false);
	});

	it('says what changed since the last check of the same file', async () => {
		const first = await call({ path: 'again.js' });
		expect(first.text).not.toMatch(/since the last check|check_3d state/i);
		const same = await call({ path: 'again.js' });
		expect(same.text.split('\n')[1]).toBe('Nothing changed since the last check.');
		expect(same.text).not.toContain('[check_3d state]');

		await call({ path: 'grow.js' });
		writeFileSync(join(root, 'grow.js'), FLASK.replace('[0.04, 0.3]', '[0.04, 0.6]'));
		const grown = await call({ path: 'grow.js' });
		expect(grown.text.split('\n')[1]).toMatch(/^Since the last check: .*height/);
	});

	it('stops a module that never returns, then carries on', async () => {
		const r = await call({ path: 'loop.js' });
		expect(r).toMatchObject({ isError: true });
		expect(r.text).toMatch(/was stopped/);
		expect((await call({ path: 'flask.js' })).text).toMatch(/^Wrote flask\.glb\./);
	});
});

/** The processes whose parent is `pid`. */
function children(pid: number): number[] {
	try {
		return execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' })
			.split('\n')
			.filter(Boolean)
			.map(Number);
	} catch {
		return []; // pgrep exits 1 when it finds none
	}
}

describe('the idle browser', () => {
	it('closes Chromium after a spell with no calls, and launches it again for the next', async () => {
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [CLI, '--root', root],
			env: { ...process.env, CHECK_3D_IDLE_MS: '500' } as Record<string, string>,
			stderr: 'inherit'
		});
		const idle = new Client({ name: 'idle-test', version: '0' });
		await idle.connect(transport);
		const pid = transport.pid!;
		const check = () =>
			idle.callTool({ name: 'check_3d', arguments: { path: 'flask.js' } }, undefined, {
				timeout: 60_000
			}) as Promise<CallToolResult>;
		try {
			expect((await check()).isError).toBeFalsy();
			expect(children(pid).length).toBeGreaterThan(0);
			await expect.poll(() => children(pid), { timeout: 10_000, interval: 250 }).toEqual([]);
			expect((await check()).isError).toBeFalsy();
		} finally {
			await idle.close();
		}
	});
});
