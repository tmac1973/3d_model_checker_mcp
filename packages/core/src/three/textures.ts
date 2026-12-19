/**
 * `kit.texture('<path>')`: a build module's images (PNG, JPEG or WebP). The
 * sandboxed page has an opaque origin and can't read project files, so
 * `check_3d` finds every literal path in the module sources, reads those
 * images first and hands them to the page as data URLs (`runModule.ts`).
 */

/** The most images one run may use: room for a few full PBR sets. */
export const MAX_TEXTURES = 16;
/** The largest image a module may use. */
export const MAX_TEXTURE_BYTES = 4 * 1024 * 1024;

/** The image types a texture may be, by extension. */
const IMAGE_TYPES: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	webp: 'image/webp'
};

/** The image type for a texture path, or null when it isn't one the page can decode. */
export function imageType(path: string): string | null {
	const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase();
	return (ext && IMAGE_TYPES[ext]) || null;
}

const CALL = /kit\.texture\(\s*(['"])([^'"\n]+)\1\s*\)/g;

/** The literal paths a source passes to `kit.texture`, each once, in order. */
export function textureRefs(source: string): string[] {
	const seen = new Set<string>();
	for (const m of source.matchAll(CALL)) seen.add(m[2]);
	return [...seen];
}

/**
 * `ref` joined to the module's folder `dir` (`''` for the working folder),
 * with `.` and `..` folded away; null when `ref` is absolute or climbs out of
 * the top of `dir`.
 */
export function texturePath(dir: string, ref: string): string | null {
	if (/^([/\\]|[A-Za-z]:)/.test(ref)) return null;
	const root = /^[/\\]/.test(dir) ? '/' : '';
	const parts: string[] = [];
	for (const p of [...dir.split(/[/\\]+/), ...ref.split(/[/\\]+/)]) {
		if (p === '' || p === '.') continue;
		if (p !== '..') parts.push(p);
		else if (!parts.pop()) return null;
	}
	return root + parts.join('/');
}
