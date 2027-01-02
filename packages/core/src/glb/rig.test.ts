import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { clip, pivotRig, skinnedLeg, turn } from './motionFixtures.ts';
import { boneNameList, rigOf, trackNodes } from './rig.ts';

describe('rigOf', () => {
	it('counts a skinned mesh by its skeleton', () => {
		const { root } = skinnedLeg();
		expect(rigOf(root, new Set())).toEqual({ rig: 'skinned', bones: 3 });
	});

	it('counts a rigid rig by the non-mesh nodes its clips move', () => {
		const clips = [
			clip(
				'Wave',
				1,
				turn('Shoulder', [0, 0, 1], [0, 1], [0, 45]),
				turn('Arm', [1, 0, 0], [0, 1], [0, 10])
			)
		];
		expect(rigOf(pivotRig(), trackNodes(THREE, clips))).toEqual({ rig: 'rigid', bones: 1 });
	});
});

describe('boneNameList', () => {
	it('lists names, and shortens numbered runs of three or more', () => {
		const names = [
			'Hips',
			'Spine',
			'Spine1',
			'bone_9',
			'bone_10',
			'bone_11',
			'Hand',
			'f1',
			'f2',
			''
		];
		expect(boneNameList(names)).toBe(
			'Hips, Spine, Spine1, bone_9 … bone_11, Hand, f1, f2, (unnamed)'
		);
	});

	it('keeps runs apart when the numbers skip or the names differ', () => {
		expect(boneNameList(['a1', 'a2', 'a4', 'b5', 'b6'])).toBe('a1, a2, a4, b5, b6');
	});

	it('counts what is past the limit', () => {
		const names = Array.from({ length: 90 }, (_, i) => `b${i}x`);
		expect(boneNameList(names)).toMatch(/b79x and 10 more$/);
	});
});
