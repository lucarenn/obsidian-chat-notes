import { requestUrl, RequestUrlResponse } from "obsidian";
import { imageExtension } from "./cache-index";

/* A minimal page reader: the title and the preview image, nothing else. requestUrl goes
   through Obsidian rather than the browser, so pages don't block it for CORS. */

const FETCH_TIMEOUT_MS = 8000;
// a preview image bigger than this isn't stored; the card then shows without one
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export interface FetchedPreview {
	title: string;
	site: string;
	image: { data: ArrayBuffer; extension: string } | null;
}

// null when the page can't be loaded or has nothing worth showing
export async function fetchPreview(url: string): Promise<FetchedPreview | null> {
	const response = await get(url);
	if (!response) return null;

	const page = new URL(url);
	const host = page.hostname.replace(/^www\./, "");
	const contentType = headerValue(response.headers, "content-type");

	// a direct link to an image previews as the image itself
	if (imageExtension(contentType)) {
		const name = safeDecode(page.pathname.split("/").pop() ?? "");
		return { title: name || host, site: host, image: readImage(response) };
	}
	if (contentType && !contentType.toLowerCase().includes("html")) return null;

	const doc = new DOMParser().parseFromString(response.text, "text/html");
	const meta = (...keys: string[]) => {
		for (const key of keys) {
			const value = doc.querySelector(`meta[property="${key}"], meta[name="${key}"]`)
				?.getAttribute("content")?.trim();
			if (value) return value;
		}
		return "";
	};

	const title = flatten(meta("og:title", "twitter:title") || doc.title);
	const imageUrl = resolveHttpUrl(meta("og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"), url);
	const image = imageUrl ? await fetchImage(imageUrl) : null;

	if (!title && !image) return null;
	return { title: title || host, site: flatten(meta("og:site_name")) || host, image };
}

async function fetchImage(url: string): Promise<FetchedPreview["image"]> {
	const response = await get(url);
	return response ? readImage(response) : null;
}

function readImage(response: RequestUrlResponse): FetchedPreview["image"] {
	const extension = imageExtension(headerValue(response.headers, "content-type"));
	if (!extension) return null;
	const data = response.arrayBuffer;
	if (data.byteLength === 0 || data.byteLength > MAX_IMAGE_BYTES) return null;
	return { data, extension };
}

async function get(url: string): Promise<RequestUrlResponse | null> {
	try {
		const response = await withTimeout(requestUrl({ url, method: "GET", throw: false }), FETCH_TIMEOUT_MS);
		return response.status < 400 ? response : null;
	} catch {
		return null;
	}
}

// requestUrl can't be aborted; a slow page is abandoned, not cancelled
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error("timeout")), ms);
		promise.then(
			value => { window.clearTimeout(timer); resolve(value); },
			(error: unknown) => { window.clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))); }
		);
	});
}

function resolveHttpUrl(href: string, base: string): string {
	if (!href) return "";
	try {
		const resolved = new URL(href, base);
		return resolved.protocol === "http:" || resolved.protocol === "https:" ? resolved.href : "";
	} catch {
		return "";
	}
}

function headerValue(headers: Record<string, string>, name: string): string {
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === name) return value;
	}
	return "";
}

function flatten(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function safeDecode(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}
