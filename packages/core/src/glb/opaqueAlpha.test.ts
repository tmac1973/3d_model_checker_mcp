import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { opaqueAlphaWarnings } from './opaqueAlpha';

/** A 4 × 4 map whose first `clear` columns have no alpha. */
function map(clear: number): THREE.DataTexture {
	const data = new Uint8Array(64).fill(200);
	for (let i = 0; i < 16; i++) data[i * 4 + 3] = i % 4 < clear ? 0 : 255;
	return new THREE.DataTexture(data, 4, 4);
}

/** A 1 × 1 plane: its UVs cover the whole map. */
function plane(params: THREE.MeshStandardMaterialParameters) {
	const mat = new THREE.MeshStandardMaterial({ name: 'Skin', ...params });
	return new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
}

const warn = (...meshes: THREE.Mesh[]) => {
	const root = new THREE.Group().add(...meshes);
	root.updateMatrixWorld(true);
	return opaqueAlphaWarnings(THREE, root);
};

describe('opaqueAlphaWarnings', () => {
	it('warns of an opaque material over a see-through part of its map, with its share', () => {
		const [line, ...more] = warn(plane({ map: map(1) }));
		expect(more).toEqual([]);
		expect(line).toMatch(
			/^Material 'Skin' is opaque, but its colour map is see-through over 2[45]%/
		);
	});

	it('says nothing when the map is solid, or the material uses its alpha', () => {
		expect(warn(plane({ map: map(0) }))).toEqual([]);
		expect(warn(plane({ map: map(1), transparent: true }))).toEqual([]);
		expect(warn(plane({ map: map(1), alphaTest: 0.5 }))).toEqual([]);
		expect(warn(plane({}))).toEqual([]);
	});

	it('ignores see-through texels no triangle uses, as the gaps in an atlas are', () => {
		const mesh = plane({ map: map(2) });
		const uv = mesh.geometry.getAttribute('uv');
		for (let i = 0; i < uv.count; i++) uv.setX(i, 0.5 + uv.getX(i) / 2);
		expect(warn(mesh)).toEqual([]);
	});

	it('adds up the meshes that share a material, by area in the scene', () => {
		const mesh = plane({ map: map(4) });
		const solid = new THREE.Mesh(mesh.geometry.clone(), mesh.material);
		const uv = solid.geometry.getAttribute('uv');
		for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.9, 0.9);
		(mesh.material.map as THREE.DataTexture).image.data![15 * 4 + 3] = 255;
		solid.scale.setScalar(3);
		const lines = warn(mesh, solid);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(/over 9\.\d%/);
	});
});
