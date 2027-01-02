/**
 * `check_3d`'s result as data, for a client or a build step that checks
 * models without reading the text: whether it passed, what failed, and the
 * model's numbers. MCP sends it as the result's `structuredContent`, beside
 * the text and the sheet, and the tool lists `OUTPUT_SCHEMA` so a client
 * knows its shape.
 */
import type { BendReport, Check3dReply, ViewPart } from '3d_model_checker_core';

/** At most this many parts are listed, heaviest first. */
export const MAX_PARTS = 200;

const round = (x: number) => Math.round(x * 1e4) / 1e4;
const strings = { type: 'array', items: { type: 'string' } } as const;
const vec3 = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 } as const;

export const OUTPUT_SCHEMA = {
	type: 'object',
	properties: {
		ok: { type: 'boolean', description: 'True when nothing failed; warnings do not count.' },
		problems: { ...strings, description: 'What failed, one line each.' },
		model: {
			type: 'object',
			description: 'The model, when the check got as far as reading it.',
			properties: {
				size: { ...vec3, description: 'Bounding box size in metres (x, y, z).' },
				height: { type: 'number' },
				meshes: { type: 'number' },
				triangles: { type: 'number' },
				drawCalls: { type: 'number' },
				watertight: { type: 'boolean', description: 'Every mesh closed and manifold.' },
				warnings: strings,
				floating: strings,
				nearGaps: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							part: { type: 'string' },
							other: { type: 'string' },
							gap: { type: 'number' }
						}
					}
				},
				parts: {
					type: 'array',
					description: `Each part, heaviest first (at most ${MAX_PARTS}).`,
					items: {
						type: 'object',
						properties: {
							name: { type: 'string' },
							triangles: { type: 'number' },
							material: { type: 'string' },
							size: vec3,
							boundaryEdges: { type: 'number' },
							nonManifoldEdges: { type: 'number' }
						}
					}
				},
				materials: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							name: { type: 'string' },
							type: { type: 'string' },
							maps: strings
						}
					}
				},
				view: {
					type: 'object',
					description: 'The part a close-up (view) shows, measured on its own.',
					properties: {
						name: { type: 'string' },
						size: vec3,
						min: vec3,
						max: vec3,
						triangles: { type: ['number', 'null'] }
					}
				},
				clips: {
					type: 'array',
					items: {
						type: 'object',
						properties: { name: { type: 'string' }, duration: { type: 'number' } }
					}
				}
			}
		},
		bend: {
			type: 'object',
			description: 'How the rig took the bend test (bend: true).',
			properties: {
				skeleton: { type: 'string', enum: ['humanoid', 'other'] },
				bones: { type: 'number' },
				boneNames: { ...strings, description: 'As an animation module finds them.' },
				warnings: strings,
				poses: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							name: { type: 'string' },
							stretched: {
								type: 'number',
								description: 'Edges pulled far past their length at rest.'
							},
							worst: {
								type: ['object', 'null'],
								description: 'The edge that grew most, in metres, and the bones its ends follow.',
								properties: { from: { type: 'number' }, to: { type: 'number' }, bones: strings }
							}
						}
					}
				}
			}
		}
	},
	required: ['ok', 'problems']
};

const viewOf = (v: ViewPart) => ({
	name: v.name,
	size: v.bounds.size.map(round),
	min: v.bounds.min.map(round),
	max: v.bounds.max.map(round),
	triangles: v.triangles
});

const bendOf = (b: BendReport) => ({
	skeleton: b.skeleton,
	bones: b.bones,
	boneNames: b.boneNames,
	warnings: b.warnings,
	poses: b.poses.map((p) => ({
		name: p.name,
		stretched: p.stretched,
		worst: p.worst && {
			from: round(p.worst.from),
			to: round(p.worst.to),
			bones: p.worst.bones
		}
	}))
});

/** The reply as data; null for an error, which has only its message. */
export function structuredOf(reply: Check3dReply): Record<string, unknown> | null {
	if ('error' in reply) return null;
	const problems = reply.problems.map((p) => p.replace(/^- /, ''));
	const r = reply.report;
	if (!r) return { ok: reply.ok, problems };
	const parts = [...r.parts].sort((a, b) => b.triangles - a.triangles).slice(0, MAX_PARTS);
	const bend = reply.bend;
	return {
		ok: reply.ok,
		problems,
		...(bend ? { bend: bendOf(bend) } : {}),
		model: {
			size: r.bounds.size.map(round),
			height: round(r.height),
			meshes: r.meshes,
			triangles: r.triangles,
			drawCalls: r.drawCalls,
			watertight: r.parts.every((p) => !p.boundaryEdges && !p.nonManifoldEdges),
			warnings: r.warnings,
			floating: r.floating,
			nearGaps: r.nearGaps.map((g) => ({ ...g, gap: round(g.gap) })),
			parts: parts.map((p) => ({
				name: p.name,
				triangles: p.triangles,
				material: p.material,
				size: [0, 1, 2].map((i) => round(p.max[i] - p.min[i])),
				boundaryEdges: p.boundaryEdges,
				nonManifoldEdges: p.nonManifoldEdges
			})),
			materials: r.materials.map((m) => ({
				name: m.name,
				type: m.type,
				maps: [...(m.map ? ['color'] : []), ...(m.maps ?? [])]
			})),
			clips: r.animations.map((a) => ({ name: a.name, duration: round(a.duration) })),
			...(reply.view ? { view: viewOf(reply.view) } : {})
		}
	};
}
