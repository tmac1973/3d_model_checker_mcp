import { describe, expect, it } from 'vitest';
import type { Check3dReply } from '3d_model_checker_core';
import { structuredOf } from './structured.ts';

const part = (name: string, triangles: number, open = 0) => ({
	name,
	min: [0, 0, 0],
	max: [1, 2.123456, 1],
	triangles,
	material: 'Skin',
	doubleSided: false,
	boundaryEdges: open,
	nonManifoldEdges: 0
});

describe('structuredOf', () => {
	it('gives the numbers, parts heaviest first, and whether every mesh is closed', () => {
		const reply = {
			text: '…',
			ok: true,
			problems: [],
			report: {
				bounds: { size: [1, 2.123456, 1] },
				height: 2.123456,
				meshes: 2,
				triangles: 30,
				drawCalls: 2,
				warnings: ['A warning.'],
				floating: [],
				nearGaps: [{ part: 'Hat', other: 'Head', gap: 0.0041234 }],
				parts: [part('Hat', 10, 4), part('Body', 20)],
				materials: [{ name: 'Skin', type: 'Standard', map: [2, 2], maps: ['normal'] }],
				animations: [{ name: 'Idle', duration: 2, tracks: 1 }]
			}
		} as unknown as Check3dReply;
		expect(structuredOf(reply)).toMatchObject({
			ok: true,
			model: {
				height: 2.1235,
				watertight: false,
				nearGaps: [{ part: 'Hat', other: 'Head', gap: 0.0041 }],
				parts: [
					{ name: 'Body', triangles: 20 },
					{ name: 'Hat', boundaryEdges: 4 }
				],
				materials: [{ name: 'Skin', maps: ['color', 'normal'] }],
				clips: [{ name: 'Idle', duration: 2 }]
			}
		});
	});

	it('gives only ok and the problems when there was no model, and nothing for an error', () => {
		const failed: Check3dReply = { text: '…', ok: false, problems: ['- x is not defined'] };
		expect(structuredOf(failed)).toEqual({ ok: false, problems: ['x is not defined'] });
		expect(structuredOf({ error: 'No such file' })).toBeNull();
	});

	it('measures the close-up part when there is one', () => {
		const reply = {
			text: '…',
			ok: true,
			problems: [],
			view: {
				name: 'Stairs',
				bounds: { min: [4.5, 0.1, -0.15], max: [5.5, 0.7, 0.75], size: [1, 0.6, 0.9] },
				triangles: 36
			},
			report: {
				bounds: { size: [20, 0.7, 10] },
				height: 0.7,
				meshes: 4,
				triangles: 48,
				drawCalls: 4,
				warnings: [],
				floating: [],
				nearGaps: [],
				parts: [],
				materials: [],
				animations: []
			}
		} as unknown as Check3dReply;
		expect(structuredOf(reply)).toMatchObject({
			model: {
				size: [20, 0.7, 10],
				view: { name: 'Stairs', size: [1, 0.6, 0.9], min: [4.5, 0.1, -0.15], triangles: 36 }
			}
		});
	});
});
