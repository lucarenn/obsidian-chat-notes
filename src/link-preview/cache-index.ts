/* The on-disk format of the link preview cache: one index.json keyed by URL, plus one image
   file per preview next to it. Pure, so it is covered by tests; reading and writing it lives
   in cache.ts. */

export interface PreviewEntry {
	title: string;
	site: string;
	// file name inside the cache folder; absent when the page had no usable image
	image?: string;
	// the stored image's pixel size, so a card can be laid out before the image has loaded
	width?: number;
	height?: number;
	// ms since epoch
	fetched: number;
	// the page couldn't be loaded or had nothing to show: kept so it isn't refetched on every
	// render, and retried by the fetch command
	failed?: boolean;
}

const INDEX_VERSION = 1;

/* Anything that isn't a well-formed entry is dropped rather than trusted: the file sits in
   the vault and may have been edited, synced half-way or written by a newer version. */
export function parseIndex(text: string): Map<string, PreviewEntry> {
	const entries = new Map<string, PreviewEntry>();

	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return entries;
	}
	if (!isRecord(data) || data.version !== INDEX_VERSION || !isRecord(data.entries)) return entries;

	for (const [url, raw] of Object.entries(data.entries)) {
		if (!isRecord(raw)) continue;
		const { title, site, image, width, height, fetched, failed } = raw;
		if (typeof title !== "string" || typeof site !== "string" || typeof fetched !== "number") continue;

		const entry: PreviewEntry = { title, site, fetched };
		// a plain file name only, so an edited index can't point the card outside the folder
		if (typeof image === "string" && isPlainFileName(image)) entry.image = image;
		if (isPositive(width) && isPositive(height)) {
			entry.width = width;
			entry.height = height;
		}
		if (failed === true) entry.failed = true;
		entries.set(url, entry);
	}

	return entries;
}

export function serializeIndex(entries: Map<string, PreviewEntry>): string {
	return JSON.stringify({ version: INDEX_VERSION, entries: Object.fromEntries(entries) }, null, "\t");
}

const IMAGE_EXTENSIONS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
	"image/avif": "avif",
	"image/svg+xml": "svg",
	"image/bmp": "bmp",
	"image/x-icon": "ico",
	"image/vnd.microsoft.icon": "ico",
};

// null for anything that isn't an image an <img> can show
export function imageExtension(contentType: string): string | null {
	const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
	return IMAGE_EXTENSIONS[type] ?? null;
}

// stable per URL, so refetching a preview overwrites its old image instead of leaving it behind
export function imageFileName(url: string, extension: string): string {
	return `${fnv1a(url)}.${extension}`;
}

function fnv1a(text: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

function isPlainFileName(name: string): boolean {
	return /^[\w-]+\.[a-z]+$/.test(name);
}

function isPositive(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
