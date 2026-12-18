/* Which URLs in a message body get a link preview. Pure string handling, so it is covered by
   tests; fetching, caching and the card itself live next to this file. */

// Discord's limit, and enough to keep one message from firing a burst of requests
export const MAX_PREVIEWS_PER_MESSAGE = 5;

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;

/* A fenced block opens with three or more backticks or tildes and closes with a run of the
   same character at least as long. Inside a message every fence is three long (four would
   close the message itself - see clampBackticks). */
const FENCE_OPEN = /^\s*(`{3,}|~{3,})(.*)$/;

/* Splits a message body into the lines outside code fences and the URLs that already have an
   ```embed block (written by the Link Embed plugin, which renders its own card for them).
   Fenced code is skipped entirely: a URL there is an example, not a link. */
function scanBody(content: string): { prose: string[]; embedded: Set<string> } {
	const prose: string[] = [];
	const embedded = new Set<string>();

	let fence: { marker: string; isEmbed: boolean } | null = null;

	for (const line of content.split("\n")) {
		if (fence) {
			const trimmed = line.trim();
			const closes = /^(`+|~+)$/.test(trimmed)
				&& trimmed.startsWith(fence.marker.charAt(0))
				&& trimmed.length >= fence.marker.length;
			if (closes) {
				fence = null;
			} else if (fence.isEmbed) {
				const match = /^\s*url:\s*(.+?)\s*$/.exec(line);
				if (match?.[1]) embedded.add(unquote(match[1]));
			}
			continue;
		}

		const open = FENCE_OPEN.exec(line);
		if (open?.[1]) {
			fence = { marker: open[1], isEmbed: (open[2] ?? "").trim() === "embed" };
			continue;
		}

		prose.push(line);
	}

	return { prose, embedded };
}

function unquote(value: string): string {
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
		try {
			return JSON.parse(value) as string;
		} catch {
			return value.slice(1, -1);
		}
	}
	if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
		return value.slice(1, -1).replace(/''/g, "'");
	}
	return value;
}

/* A URL in prose usually ends where the sentence does: "see https://example.com." Trailing
   punctuation is dropped, and a closing bracket only stays when the URL opened one itself
   (Wikipedia's "Foo_(bar)"). */
function trimUrl(url: string): string {
	let end = url.length;

	for (;;) {
		const last = url.charAt(end - 1);
		if (/[.,;:!?*_~]/.test(last)) {
			end--;
			continue;
		}
		if (last === ")" || last === "]") {
			const open = last === ")" ? "(" : "[";
			const body = url.slice(0, end);
			const opens = body.split(open).length - 1;
			const closes = body.split(last).length - 1;
			if (closes > opens) {
				end--;
				continue;
			}
		}
		break;
	}

	return url.slice(0, end);
}

/* The bare URLs in a message body that should get a preview, in order, without duplicates.

   Skipped, so a user can always write a link without one:
   - URLs in fenced code and in `inline code`
   - markdown links and images, [label](url) / ![alt](url): the label was a choice
   - <url>: Discord's own "don't embed this link"
   - URLs that already have an ```embed block in the message */
export function findPreviewUrls(content: string): string[] {
	const { prose, embedded } = scanBody(content);

	const text = prose.join("\n")
		// inline code, single or double backticks
		.replace(/(`{1,2})[^`\n]*?\1/g, " ")
		// markdown links and images: drop the whole thing, the URL is in the parentheses
		.replace(/!?\[[^\]\n]*\]\([^)\n]*\)/g, " ")
		// <url> autolinks, the explicit opt-out
		.replace(/<https?:\/\/[^>\s]*>/g, " ");

	const urls: string[] = [];
	for (const match of text.matchAll(URL_PATTERN)) {
		const url = trimUrl(match[0]);
		if (!isHttpUrl(url) || embedded.has(url) || urls.includes(url)) continue;
		urls.push(url);
		if (urls.length === MAX_PREVIEWS_PER_MESSAGE) break;
	}

	return urls;
}

function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.includes(".");
	} catch {
		return false;
	}
}
