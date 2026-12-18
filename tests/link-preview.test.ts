import { describe, expect, it } from "vitest";
import { findPreviewUrls, MAX_PREVIEWS_PER_MESSAGE } from "../src/link-preview/urls";
import { imageExtension, imageFileName, parseIndex, PreviewEntry, serializeIndex } from "../src/link-preview/cache-index";

describe("findPreviewUrls", () => {
	it("finds bare links in order, without duplicates", () => {
		expect(findPreviewUrls("look https://a.com/x and http://b.org then https://a.com/x"))
			.toEqual(["https://a.com/x", "http://b.org"]);
	});

	it("drops trailing sentence punctuation", () => {
		expect(findPreviewUrls("see https://a.com/page. or (https://b.com/y), ok?"))
			.toEqual(["https://a.com/page", "https://b.com/y"]);
	});

	it("keeps brackets the URL opened itself", () => {
		expect(findPreviewUrls("https://en.wikipedia.org/wiki/Foo_(bar)"))
			.toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"]);
	});

	it("skips markdown links and images", () => {
		expect(findPreviewUrls("[label](https://a.com) ![img](https://b.com/i.png)")).toEqual([]);
	});

	it("skips <url>, the explicit opt-out", () => {
		expect(findPreviewUrls("quiet <https://a.com/x> loud https://b.com"))
			.toEqual(["https://b.com"]);
	});

	it("skips inline code and fenced code", () => {
		const body = [
			"`https://a.com` and ``https://b.com``",
			"```js",
			"fetch('https://c.com')",
			"```",
			"~~~",
			"https://d.com",
			"~~~",
		].join("\n");
		expect(findPreviewUrls(body)).toEqual([]);
	});

	it("skips links that already have an embed block", () => {
		const body = [
			"https://a.com https://b.com",
			"",
			"```embed",
			'title: "A"',
			'url: "https://a.com"',
			"```",
		].join("\n");
		expect(findPreviewUrls(body)).toEqual(["https://b.com"]);
	});

	it("ignores hosts without a dot", () => {
		expect(findPreviewUrls("http://localhost:3000 https://a.com")).toEqual(["https://a.com"]);
	});

	it("stops at the per-message limit", () => {
		const body = Array.from({ length: 8 }, (_, i) => `https://site${i}.com`).join(" ");
		expect(findPreviewUrls(body)).toHaveLength(MAX_PREVIEWS_PER_MESSAGE);
	});
});

describe("preview cache index", () => {
	const entries = new Map<string, PreviewEntry>([
		["https://a.com", { title: "A", site: "a.com", image: "0123abcd.png", width: 640, height: 360, fetched: 1 }],
		["https://b.com", { title: "", site: "", fetched: 2, failed: true }],
	]);

	it("round-trips", () => {
		expect(parseIndex(serializeIndex(entries))).toEqual(entries);
	});

	it("treats unreadable or foreign files as empty", () => {
		expect(parseIndex("not json").size).toBe(0);
		expect(parseIndex("[]").size).toBe(0);
		expect(parseIndex(JSON.stringify({ version: 99, entries: {} })).size).toBe(0);
	});

	it("drops malformed entries and keeps the rest", () => {
		const text = JSON.stringify({
			version: 1,
			entries: {
				"https://ok.com": { title: "Ok", site: "ok.com", fetched: 1 },
				"https://bad.com": { title: 5, site: "bad.com", fetched: 1 },
				"https://none.com": null,
			},
		});
		expect(Array.from(parseIndex(text).keys())).toEqual(["https://ok.com"]);
	});

	it("drops an image size that isn't two positive numbers", () => {
		const text = JSON.stringify({
			version: 1,
			entries: { "https://a.com": { title: "A", site: "a", fetched: 1, width: 640, height: 0 } },
		});
		const entry = parseIndex(text).get("https://a.com");
		expect(entry?.width).toBeUndefined();
		expect(entry?.height).toBeUndefined();
	});

	it("never lets an image name point outside the cache folder", () => {
		const text = JSON.stringify({
			version: 1,
			entries: { "https://a.com": { title: "A", site: "a", fetched: 1, image: "../../notes/secret.md" } },
		});
		expect(parseIndex(text).get("https://a.com")?.image).toBeUndefined();
	});
});

describe("preview image files", () => {
	it("maps image content types and rejects the rest", () => {
		expect(imageExtension("image/png")).toBe("png");
		expect(imageExtension("IMAGE/JPEG; charset=binary")).toBe("jpg");
		expect(imageExtension("text/html")).toBeNull();
		expect(imageExtension("")).toBeNull();
	});

	it("names a URL's image the same every time, and differently per URL", () => {
		expect(imageFileName("https://a.com", "png")).toBe(imageFileName("https://a.com", "png"));
		expect(imageFileName("https://a.com", "png")).not.toBe(imageFileName("https://b.com", "png"));
		expect(imageFileName("https://a.com", "png")).toMatch(/^[0-9a-f]{8}\.png$/);
	});
});
