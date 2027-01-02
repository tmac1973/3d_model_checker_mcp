# 3D model checker

An MCP server that lets a coding agent see the 3D models it makes.

It has one tool, `check_3d`. Give it a Three.js build module and it builds the model, exports a GLB and hands back a report and a six-view render sheet (front, right, back, left, top and three-quarter, over a floor grid). Give it a `.glb` from anywhere else, Blender included, and you get the same report and sheet without anything being written. For a Three.js game that never ships a GLB, pass `glb: false` and it checks the live scene instead.

The report covers size, parts, triangle counts, materials and their maps, which meshes are open or non-manifold, parts that float or miss each other by a hair, glTF validation in plain words, and a check of every animation clip: feet that slide, limbs that pass through the floor, loops that don't close. Ask for one clip and the sheet shows it moving. Ask for one part and it frames that part close up, with a line giving that part's own size and triangle count.

A clean pass gets a short report, just the size, the counts and anything that still needs a look. Check the same file again and the report opens with what changed since the last passing check: parts added, removed, moved or resized, the triangle count, the height, the clips. If nothing changed it says so, which is usually the sign of an agent going round in circles. The server remembers the last 64 files it checked and forgets them when it restarts.

It needs no model and no network. It started as the 3D helper in [Haruspex](https://github.com/tmac1973/haruspex), which still uses the same core.

## Setup

You need Node 22 or newer and a Chromium. The server looks for one in this order:

1. `CHECK_3D_BROWSER`, if you set it to a Chromium or Chrome binary.
2. Playwright's own Chromium. Install it with `npx playwright install chromium`.
3. An installed Google Chrome.

Rendering uses SwiftShader, so it works on a machine with no GPU.

Until the packages are on npm, build from a checkout:

```bash
npm install
npm run build
```

### Claude Code

```bash
claude mcp add check-3d -- node /path/to/3d_model_checker_mcp/packages/mcp/dist/cli.js --root /path/to/your/project
```

### Any other client

Most clients take a stdio server in a JSON block like this:

```json
{
	"mcpServers": {
		"check-3d": {
			"command": "node",
			"args": [
				"/path/to/3d_model_checker_mcp/packages/mcp/dist/cli.js",
				"--root",
				"/path/to/your/project"
			]
		}
	}
}
```

`--root` is the folder the tool can see. Paths in calls are relative to it, and nothing outside it is read or written. Leave it out and the server uses the folder it was started in.

## Writing a build module

The simplest module imports nothing. Its default export gets `THREE` and a small kit, and returns an `Object3D`, or `{ object, animations }` when it has clips:

```js
export default function build(THREE, kit) {
	const asset = new THREE.Group();
	const glass = new THREE.MeshStandardMaterial({ color: 0x4aa8e0 });
	const pts = [
		[0, 0],
		[0.12, 0.02],
		[0.15, 0.1],
		[0.05, 0.22],
		[0.04, 0.3]
	].map(([x, y]) => new THREE.Vector2(x, y));
	const flask = new THREE.Mesh(new THREE.LatheGeometry(pts, 10), glass);
	flask.name = 'Flask';
	asset.add(flask);
	return asset;
}
```

A module can also be an ordinary ES module, the kind a game already has. It may import `three`, the addons the kit bundles (`RoundedBoxGeometry`, `ConvexGeometry`, `ParametricGeometry` and `BufferGeometryUtils`, from `three/addons/...` or `three/examples/jsm/...`) and its own files by relative path, up to 32 of them. It can return `{ scene, animations }` as well, or export an `Object3D` outright. When the function you want isn't the default export or `build`, name it with `export`; a module with a single named export needs nothing.

```js
import * as THREE from 'three';
import { toon } from './materials.js';

export function createHero() {
	const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1), toon(0x3366cc));
	body.name = 'Body';
	return body;
}
```

Units are metres, y is up and the front faces +z. The tool's description tells the agent the rest: the kit, animation modules, textures and the arguments for clips, close-ups and normalising a GLB.

### Textures

`kit.texture('textures/stone_color.jpg')` gives a module a `Texture` from a PNG, JPEG or WebP inside `--root`, up to 16 of them at 4 MB each. Each call gets its own `Texture`, set to sRGB as a colour map wants. A normal, roughness, metalness or AO map holds numbers rather than colours, so set its `colorSpace` to `THREE.NoColorSpace`; in native mode the report warns when one is left as sRGB. The materials line lists every map a material has.

A `.gltf` can keep its buffers and images in files beside it, the way most exporters write one. The server reads them, as long as they're inside `--root`.

### Models from an image-to-3D generator

Generators like TRELLIS.2 hand back one mesh, about a metre tall, centred on the origin, with nothing named. One call puts that right and writes a copy, leaving the original alone:

```json
{ "path": "goblin.glb", "out": "goblin_game.glb", "height": 1.2, "ground": true, "name": "Goblin" }
```

`height`, `ground` and `name` change only the file's JSON. Meshes, textures and clips are copied byte for byte, so nothing is recompressed and extensions survive. `name` fills in missing names and never replaces one that's there.

Two warnings are aimed at these files. One is for an opaque material whose colour map is see-through where the mesh uses it, which is how a generator's hair ends up as a flat white cap. The other is for more than 8 MB of textures. The checker doesn't reduce triangles or repaint anything, so set the triangle count and texture size in the generator.

### Rigged models

A rig can look fine standing still and fall apart as soon as it moves. `bend: true` shows that before the model reaches a game:

```json
{ "path": "goblin_rigged.glb", "bend": true }
```

The sheet then shows eight poses instead of the six views: arms raised, arms forward, elbows bent, one leg forward, one knee bent, sitting, bent forward, and twisted with the head turned. A model that already stands with its arms out, in a T-pose, has them lowered rather than raised. Any edge that grows to over 2.5 times its rest length, and by more than 3% of the model's height, is drawn in red, and the report names the bones it lies between. That's usually skin between the arm and the chest, or a coat that follows one leg. These are findings to weigh and never fail the check.

The limbs are found by bone name, so it knows Mixamo's, Godot's and Blender's usual ones. Any other skeleton has its biggest joints turned 40° one at a time. It also says when left and right are swapped, and when vertices follow no bone.

The report lists the bones by name, as does a plain check of a rigged model that has no clips, so an animation module can be written without digging through the file. Numbered runs are shortened: `bone_10 … bone_21`.

To animate a rigged `.glb`, pass an animation module as `anim`. Its `animate(THREE, object, kit)` gets the loaded model, bones included, and returns clips; `out` writes a copy with them added. Meshes and textures are copied as they are. Bones rarely rest at zero rotation, so build each key from the bone's own `quaternion`. three.js drops `:` from names, which makes Mixamo's `mixamorig:Hips` `mixamorigHips` in a module.

For a human-like skeleton there's an easier way than turning bones one at a time. `kit.human(object)` takes poses, and bends the knees and elbows to fit them, so planted feet don't slide:

```js
export default function animate(THREE, object, kit) {
	const human = kit.human(object);
	const walk = (u) => {
		const swing = 0.4 * Math.cos(2 * Math.PI * u);
		return {
			hips: [0, -0.05 * human.leg + 0.015 * human.leg * Math.cos(4 * Math.PI * (u - 0.3)), 0],
			feet: { Left: human.step('Left', u), Right: human.step('Right', u + 0.5) },
			turns: {
				LeftUpperArm: [['x', swing]],
				RightUpperArm: [['x', -swing]],
				Chest: [['y', 0.14 * Math.cos(2 * Math.PI * u)]]
			}
		};
	};
	return [human.clip('Walk', 1.1, walk)];
}
```

`clip(name, seconds, pose)` calls `pose(u)` with `u` from 0 to 1. For a one-shot, add `{ from: idle(0) }`: the clip starts and ends on that pose, and eases out of it and back, so a game can blend the two. Everything in a pose is a change from standing with the arms hanging, whether the model was made in a T-pose or not, and all of it is optional:

- `hips` moves the hips, in metres. The feet stay where they are, so lowering the hips makes a crouch.
- `feet` has `at`, how far a foot moves, and `pitch`, how far its toes tip down.
- `hands` has `to`, the point a wrist goes to, with the floor at y = 0, and `by`, how much of the way, from 0 to 1. To touch the floor, keep the wrist `hand` above it. A hand that can't get there is an error, and it says how much further the hips have to move.
- `turns` turns any other bone, in radians about the model's axes: `{ Chest: [['x', 0.2], ['y', 0.1]] }`. Bones go by Godot's names (`Spine`, `Chest`, `UpperChest`, `Neck`, `Head`, `LeftUpperArm`, `LeftLowerArm`, `LeftHand` and so on) on a Mixamo rig too, and fingers by their own.

`step(side, t, { stride, lift, planted })` is one foot of a walk or run in place. `stride` and `lift` are in leg lengths, and `planted` is the share of the time the foot is on the floor: 0.6 by default, and under 0.5 for a run. `leg`, `arm` and `hand` (wrist to fingertips) are the figure's own lengths in metres.

### Lighting

The sheet is lit as a studio by default: a grey backdrop, a sky light, a key light that follows each camera, and a plain room that shiny surfaces reflect, so metal and gloss look the way they would under an environment map rather than flat and dark.

A model can look quite different in the game, though. `lighting: "model"` drops the studio and lights the sheet only by the lights in the model, on a dark backdrop. Put your torch or moonlight in the module, or return a `THREE.Scene` with its own `environment` and `background`, and the sheet shows the model the way the game lights it. A model with no light of its own fails with a note saying so, rather than rendering black.

### Native mode

By default a module's model goes through `GLTFExporter`, and the report checks the GLB that comes out. Pass `glb: false` and it checks the live `Object3D` instead. Nothing is written, and the glTF validator and the warning about unnamed materials are skipped, since neither means anything to a game that never exports. Things glTF can't carry draw as they are: `ShaderMaterial`, `MeshToonMaterial`, `Points`, lines and `InstancedMesh`. `height` and `ground` only work on a GLB, so scale and place the object in the module.

### Reading the result as data

Besides the text and the sheet, every result carries `structuredContent`, and the tool lists an `outputSchema` for it. It holds `ok` and `problems`, and, once the model was read, its numbers: size, height, meshes, triangles, draw calls, whether it's watertight, its warnings, floating parts and near gaps, each part with its triangles and edges (heaviest first, up to 200), each material with its maps, the clips, and for a close-up the part it shows (`view`, with its size, bounds and triangles). A bend test adds `bend`: each pose, how many edges it stretches and the worst one. A client or a script can check a model against a budget without reading the text.

## What it doesn't do

- It doesn't rig models, or repair a rig. It shows how one bends.
- It doesn't make models. The agent writes the module; this builds it and shows the result.
- It runs one call at a time. A second call waits for the first.
- It can't decode GPU-compressed textures (KTX2, DDS, Basis). Use PNG, JPEG or WebP.
- A module gets no network. The only files it can reach are the modules it imports by relative path and the images it names with `kit.texture`, all inside `--root`. A bare import other than `three` and the bundled addons is refused, so `cannon-es` and the like won't load.

## How it works

Everything runs in one headless Chromium page, because the render sheets need WebGL. The page lives on a made-up origin that only the server answers, so the only things it can load are its own script and the three.js kit. Build modules run in a sandboxed iframe inside that page, with an opaque origin. Files reach the page through two bindings that only the page's own frame may call. A call that runs past 180 seconds (`CHECK_3D_TIMEOUT_MS`) is stopped and its browser replaced, since a module stuck in a loop freezes the page. Chromium stays open between calls and closes after two minutes with none (`CHECK_3D_IDLE_MS`), so a server that an editor keeps running for days doesn't hold a browser the whole time. The next call launches it again, which takes about a second.

## Packages

- `packages/core`, `3d_model_checker_core`: the checks, the render sheets and the module runner. It runs in any browser page, given a `Check3dHost` for files and a sandboxed frame. Haruspex hosts it in its webview.
- `packages/mcp`, `3d_model_checker_mcp`: the server.

### Releasing the core

Haruspex depends on the core through a tarball on a GitHub release. To cut one, run **Actions → Release core → Run workflow** and pick patch, minor or major. It sets the version, builds, checks and tests the package, commits the bump to `main`, tags it `core-v<version>` and attaches `3d_model_checker_core-<version>.tgz` to the release, with notes listing the PRs since the last one.

Haruspex's **Update 3D core** workflow then opens a PR that moves it to the new release. That happens within a day, or at once when this repo has the Haruspex release App's id as the `HARUSPEX_APP_ID` variable and its private key as the `HARUSPEX_APP_PRIVATE_KEY` secret.

## Development

```bash
npm run build         # both packages; the server's tests use the build
npm test
npm run check         # TypeScript
npm run format:check
```

## Licence

MIT. See `LICENSE`.
