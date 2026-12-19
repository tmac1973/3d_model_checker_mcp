import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { hasOwnLight } from './lighting.ts';

describe('hasOwnLight', () => {
	it('finds a light anywhere in the tree', () => {
		const group = new THREE.Group();
		const arm = new THREE.Group();
		arm.add(new THREE.PointLight(0xffaa55, 3, 4));
		group.add(new THREE.Mesh(new THREE.BoxGeometry()), arm);
		expect(hasOwnLight(group)).toBe(true);
	});

	it("counts a Scene's environment as a light", () => {
		const scene = new THREE.Scene();
		scene.add(new THREE.Mesh(new THREE.BoxGeometry()));
		expect(hasOwnLight(scene)).toBe(false);
		scene.environment = new THREE.Texture();
		expect(hasOwnLight(scene)).toBe(true);
	});
});
