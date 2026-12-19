import { describe, expect, it } from 'vitest';
import { HISTORY_ARG, STATE_MARKER, type Check3dReply } from '3d_model_checker_core';
import { CheckHistory, MAX_ENTRIES } from './history.ts';

const reply = (text: string): Check3dReply => ({ text, ok: true, problems: [] });

describe('CheckHistory', () => {
	it('passes null the first time, then the snapshot the last reply carried', () => {
		const h = new CheckHistory('/root');
		const key = h.key({ path: 'a.js' })!;
		expect(h.before(key, { path: 'a.js' })).toEqual({ path: 'a.js', [HISTORY_ARG]: null });
		const out = h.after(key, reply(`Wrote a.glb.${STATE_MARKER}{"v":1,"hash":"x"}`));
		expect(out).toMatchObject({ text: 'Wrote a.glb.' });
		expect(h.before(key, { path: 'a.js' })[HISTORY_ARG]).toEqual({ v: 1, hash: 'x' });
	});

	it('keys a file by its path under the root, however it is spelled', () => {
		const h = new CheckHistory('/root');
		expect(h.key({ path: './game/a.js' })).toBe(h.key({ path: 'game/a.js' }));
		expect(h.key({})).toBeNull();
	});

	it('keeps the last snapshot when a reply carries none, as a failed check does', () => {
		const h = new CheckHistory('/root');
		const key = h.key({ path: 'a.js' })!;
		h.after(key, reply(`ok${STATE_MARKER}{"v":1}`));
		expect(h.after(key, { error: 'x is not defined' })).toEqual({ error: 'x is not defined' });
		h.after(key, reply('Build failed.'));
		expect(h.before(key, {})[HISTORY_ARG]).toEqual({ v: 1 });
	});

	it(`remembers at most ${MAX_ENTRIES} files, forgetting the oldest`, () => {
		const h = new CheckHistory('/root');
		for (let i = 0; i <= MAX_ENTRIES; i++) h.after(`/root/${i}.js`, reply(`ok${STATE_MARKER}${i}`));
		expect(h.before('/root/0.js', {})[HISTORY_ARG]).toBeNull();
		expect(h.before('/root/1.js', {})[HISTORY_ARG]).toBe(1);
	});
});
