import { imageExtension } from "./cache-index";

/* Preview images are stored at most this many pixels on their longer side: about twice the
   card's width, for high-density screens. A full-size product photo would cost a decode of
   many megapixels on every re-render, long enough to show as a flash. */
export const MAX_IMAGE_SIDE = 900;

export interface ShrunkImage {
	data: ArrayBuffer;
	extension: string;
	width: number;
	height: number;
}

export function needsShrinking(width: number, height: number): boolean {
	return Math.max(width, height) > MAX_IMAGE_SIDE;
}

/* A smaller copy of an image, or null when it is small enough, can't be decoded, or is a
   format that would lose something (a GIF its animation, an SVG nothing to gain). WebP keeps
   transparency; where the platform can't write it, the canvas falls back to PNG. */
export async function shrinkImage(data: ArrayBuffer, extension: string): Promise<ShrunkImage | null> {
	if (extension === "gif" || extension === "svg") return null;

	let bitmap: ImageBitmap;
	try {
		bitmap = await createImageBitmap(new Blob([data]));
	} catch {
		return null;
	}

	try {
		if (!needsShrinking(bitmap.width, bitmap.height)) return null;

		const scale = MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height);
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));

		const canvas = createEl("canvas", { attr: { width, height } });
		const context = canvas.getContext("2d");
		if (!context) return null;
		context.imageSmoothingQuality = "high";
		context.drawImage(bitmap, 0, 0, width, height);

		const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.85));
		const shrunkExtension = blob ? imageExtension(blob.type) : null;
		if (!blob || !shrunkExtension) return null;

		return { data: await blob.arrayBuffer(), extension: shrunkExtension, width, height };
	} finally {
		bitmap.close();
	}
}
