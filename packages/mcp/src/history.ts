/**
 * The last passing `check_3d` of each file, so the next check of it can say
 * what changed ("Since the last check: moved Body (50 cm).", or "Nothing
 * changed since the last check."). One server serves one client, so the key
 * is the file's path under the root.
 *
 * The snapshot is the core's (`glb/checkDiff.ts`); this only keeps it. Before
 * a call the last one goes to the core under `HISTORY_ARG` (null when there
 * is none yet); the core puts the new one on the reply's last line after
 * `STATE_MARKER`, and `after` takes it off before the reply goes out. A
 * failed check sends none, so the next compares with the last that passed.
 * Nothing is kept across restarts.
 */
import { resolve } from 'node:path';
import { HISTORY_ARG, STATE_MARKER, type Check3dReply } from '3d_model_checker_core';

/** How many files are remembered, the oldest forgotten first. */
export const MAX_ENTRIES = 64;
/** A snapshot longer than this is not kept. */
const MAX_SNAPSHOT_CHARS = 64 * 1024;

export class CheckHistory {
	/** Newest last. */
	private readonly entries = new Map<string, unknown>();

	constructor(private readonly root: string) {}

	/** The key for a call's file, or null when it names none. */
	key(args: Record<string, unknown>): string | null {
		const path = typeof args.path === 'string' ? args.path.trim() : '';
		return path ? resolve(this.root, path) : null;
	}

	/** The call's arguments with the last snapshot of its file put in. */
	before(key: string, args: Record<string, unknown>): Record<string, unknown> {
		return { ...args, [HISTORY_ARG]: this.entries.get(key) ?? null };
	}

	/** The reply without its snapshot line, keeping the snapshot for `key`. */
	after(key: string, reply: Check3dReply): Check3dReply {
		if ('error' in reply) return reply;
		const at = reply.text.lastIndexOf(STATE_MARKER);
		if (at < 0) return reply;
		const line = reply.text.slice(at + STATE_MARKER.length);
		const text = reply.text.slice(0, at);
		if (line.length <= MAX_SNAPSHOT_CHARS) {
			try {
				const snapshot: unknown = JSON.parse(line);
				this.entries.delete(key);
				this.entries.set(key, snapshot);
				while (this.entries.size > MAX_ENTRIES) {
					this.entries.delete(this.entries.keys().next().value!);
				}
			} catch {
				// Not a snapshot: keep the last one.
			}
		}
		return { ...reply, text };
	}
}
