import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { inspectObject3d } from './inspectObject';

describe('inspectObject3d (native Three.js)', () => {
	it('inspects a live Object3D with native materials without glTF export or unnamed-material warnings', () => {
		const group = new THREE.Group();
		const toon = new THREE.Mesh(
			new THREE.BoxGeometry(1, 2, 1),
			new THREE.MeshToonMaterial({ color: 0x33aa66 })
		);
		toon.name = 'Body';
		toon.position.y = 1;
		const shader = new THREE.Mesh(
			new THREE.SphereGeometry(0.4, 8, 8),
			new THREE.ShaderMaterial({
				vertexShader: 'void main() { gl_Position = vec4(0.0); }',
				fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }'
			})
		);
		shader.name = 'Aura';
		shader.position.y = 2;
		group.add(toon, shader);

		const res = inspectObject3d(THREE, { scene: group, animations: [] }, { native: true });
		if ('problems' in res) throw new Error(res.problems.join('\n'));
		expect(res.report.meshes).toBe(2);
		expect(res.report.height).toBeCloseTo(2.4, 1);
		expect(res.text).toContain('2 meshes');
		// Native mode skips the external-engine unnamed-material warning.
		expect(res.report.warnings.some((w) => w.includes('no name'))).toBe(false);
	});

	it('accepts non-mesh renderables (Points / LineSegments) in native mode', () => {
		const geo = new THREE.BufferGeometry().setFromPoints([
			new THREE.Vector3(0, 0, 0),
			new THREE.Vector3(1, 1, 1)
		]);
		const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff }));
		pts.name = 'Sparks';

		const nativeRes = inspectObject3d(THREE, { scene: pts, animations: [] }, { native: true });
		expect('problems' in nativeRes).toBe(false);

		const glbRes = inspectObject3d(THREE, { scene: pts, animations: [] }, { native: false });
		expect('problems' in glbRes && glbRes.problems).toContain('The GLB has no meshes.');
	});

	it('reports missing clip with object wording in native mode', () => {
		const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
		const res = inspectObject3d(
			THREE,
			{ scene: mesh, animations: [] },
			{ native: true, clip: 'Walk' }
		);
		expect(res).toEqual({
			problems: ['No clip named Walk. The object has no clips.'],
			argument: 'clip'
		});
	});

	it('asks for a light of its own under lighting: "model", and takes one', () => {
		const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
		mesh.name = 'Crate';
		const dark = inspectObject3d(
			THREE,
			{ scene: mesh, animations: [] },
			{ native: true, lighting: 'model' }
		);
		expect(dark).toMatchObject({ argument: 'lighting' });
		expect('problems' in dark && dark.problems[0]).toMatch(/The object has none/);

		const group = new THREE.Group();
		const torch = new THREE.PointLight(0xffaa55, 3, 4);
		torch.position.set(0.8, 1.2, 0.8);
		group.add(mesh.clone(), torch);
		const lit = inspectObject3d(
			THREE,
			{ scene: group, animations: [] },
			{ native: true, lighting: 'model' }
		);
		expect('problems' in lit).toBe(false);
	});

	it("measures a close-up's part on its own, not the whole model", () => {
		const room = new THREE.Group();
		const floor = new THREE.Mesh(
			new THREE.BoxGeometry(20, 0.2, 10),
			new THREE.MeshStandardMaterial()
		);
		floor.name = 'Floor';
		const stairs = new THREE.Group();
		stairs.name = 'Stairs';
		for (let i = 0; i < 3; i++) {
			const step = new THREE.Mesh(new THREE.BoxGeometry(1, 0.2, 0.3), floor.material);
			step.name = `Step${i}`;
			step.position.set(0, 0.2 + i * 0.2, i * 0.3);
			stairs.add(step);
		}
		stairs.position.x = 5;
		room.add(floor, stairs);
		const res = inspectObject3d(
			THREE,
			{ scene: room, animations: [] },
			{ native: true, view: 'Stairs' }
		);
		if ('problems' in res) throw new Error(res.problems.join('\n'));
		expect(res.text.split('\n')[0]).toBe(
			"Close-up of Stairs: 1.00 × 0.60 × 0.90 m (x × y × z), 36 triangles; bottom at y = 0.10. The size below is the whole model's."
		);
		expect(res.text).toContain('Size: 20.00 × 0.80 × 10.00 m');
		expect(res.view).toMatchObject({ name: 'Stairs', triangles: 36 });
	});
});
