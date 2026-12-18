import { MarkdownView, App, TFile, TAbstractFile, Notice } from "obsidian";
import { Message, MessageEntry, MessageBlock } from "./types";


export function isChatFile(app: App, file: TFile): boolean {
	const cache = app.metadataCache.getFileCache(file);
	return cache?.frontmatter?.type === "chat-note";
}

// kept between calls - all this needs is the 2d context's color parser
let colorProbe: CanvasRenderingContext2D | null | undefined;

function getColorProbe(): CanvasRenderingContext2D | null {
	if (colorProbe === undefined) {
		colorProbe = createEl("canvas").getContext("2d");
	}
	return colorProbe;
}

/* RGB channels of any color CSS accepts ("white", "#abc", "rgb(...)", "hsl(...)"), via the
   canvas color parser - a YAML override is whatever the user typed, not just hex. Alpha is
   ignored: what shows through a translucent bubble isn't knowable from here. */
function parseColorChannels(color: string): [number, number, number] | undefined {
	const probe = getColorProbe();
	if (!probe) return undefined;

	// a rejected value leaves fillStyle untouched, so it is probed over two different
	// sentinels - one sentinel alone would misread that exact color as invalid
	probe.fillStyle = "#000000";
	probe.fillStyle = color;
	const overBlack = probe.fillStyle;

	probe.fillStyle = "#ffffff";
	probe.fillStyle = color;
	const overWhite = probe.fillStyle;

	// fillStyle may also hold a gradient/pattern, so only the string form is a color
	if (typeof overWhite !== "string" || overBlack !== overWhite) return undefined;

	if (overWhite.startsWith("#")) {
		const value = parseInt(overWhite.slice(1), 16);
		if (Number.isNaN(value)) return undefined;
		return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
	}

	// guarded on the rgb prefix: wide-gamut input serialises as "color(srgb 1 0 0)", whose
	// 0-1 components would otherwise be read as 0-255 ones
	if (!overWhite.startsWith("rgb")) return undefined;

	const channels = overWhite.match(/[\d.]+/g);
	if (!channels || channels.length < 3) return undefined;

	return [Number(channels[0]), Number(channels[1]), Number(channels[2])];
}

// black or white text for readable contrast on a user-chosen background; falls back to
// light text for a value CSS itself can't read as a color
export function getReadableTextColor(color: string): string {
	const channels = parseColorChannels(color);
	if (!channels) return "#f5f5f5";

	const [r, g, b] = channels;

	const brightness = (r * 299 + g * 587 + b * 114) / 1000;
	return brightness > 150 ? "#1a1a1a" : "#f5f5f5";
}

/* Message ids are compared and incremented as decimal strings, never as numbers: an
   imported Discord snowflake is 19 digits, past what a JS number holds exactly, so
   `Number(maxId) + 1` would silently land on an existing id (or skip one). */

export function isNumericId(id: string): boolean {
	return /^\d+$/.test(id);
}

function stripLeadingZeros(value: string): string {
	const trimmed = value.replace(/^0+/, "");
	return trimmed === "" ? "0" : trimmed;
}

// longer number wins; equal lengths compare lexicographically
export function compareNumericIds(a: string, b: string): number {
	const left = stripLeadingZeros(a);
	const right = stripLeadingZeros(b);

	if (left.length !== right.length) return left.length - right.length;
	if (left === right) return 0;
	return left < right ? -1 : 1;
}

// schoolbook carry, exact at any length
export function incrementNumericId(value: string): string {
	const digits = stripLeadingZeros(value).split("");

	for (let index = digits.length - 1; index >= 0; index--) {
		const digit = Number(digits[index] ?? "0") + 1;

		if (digit < 10) {
			digits[index] = String(digit);
			return digits.join("");
		}

		digits[index] = "0"; // carry into the next column up
	}

	// every column carried (999 -> 1000), so the number gained a digit
	return "1" + digits.join("");
}

// DD.MM.YYYY with an optional HH:MM, leading zeros optional
export const TIMESTAMP_PATTERN = /^\d{1,2}\.\d{1,2}\.\d{4}( \d{1,2}:\d{2})?$/;
export const TIMESTAMP_PLACEHOLDER = "DD.MM.YYYY HH:MM";

export function isValidTimestamp(value: string): boolean {
	return TIMESTAMP_PATTERN.test(value.trim());
}

export function formatTimestamp(date: Date = new Date()): string {
	const pad = (value: number) => String(value).padStart(2, "0");

	return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`
		+ ` ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/* A message body lives inside a four-backtick fence, so a run of four or more backticks in it
   would close the block early. Such runs are shortened to three. */
export const MAX_CONTENT_BACKTICKS = 3;

export function clampBackticks(content: string): string {
	return content.replace(/`{4,}/g, "`".repeat(MAX_CONTENT_BACKTICKS));
}

/* Sets one header key on a block's lines (fence lines included), in place: an existing line is
   rewritten where it is, a new one goes just above "~~~", and null removes it. Keys match the way
   Header.fromLines reads them, and only the header is searched. A block without a separator is
   returned unchanged. */
export function setHeaderField(lines: string[], key: string, value: string | null): string[] {
	const headerEnd = lines.indexOf("~~~");
	if (headerEnd === -1) return lines;

	const matches: number[] = [];
	lines.slice(0, headerEnd).forEach((line, index) => {
		const colon = line.indexOf(":");
		if (colon !== -1 && line.slice(0, colon).trim() === key) matches.push(index);
	});

	const updated = [...lines];

	// duplicates of the key are dropped, so the line written is the one that is read back
	for (const index of matches.slice(1).reverse()) updated.splice(index, 1);

	const first = matches[0];
	if (value === null) {
		if (first !== undefined) updated.splice(first, 1);
	} else if (first !== undefined) {
		updated[first] = `${key}: ${value}`;
	} else {
		updated.splice(headerEnd, 0, `${key}: ${value}`);
	}

	return updated;
}

export function scrollDocument(view: MarkdownView, position: "top" | "bottom") {
	const preview = view.containerEl.querySelector(".markdown-preview-view");
	const cmScroller = view.containerEl.querySelector(".cm-scroller");

	const targetTop = position === "top" ? 0 : Number.MAX_SAFE_INTEGER;

	if (cmScroller) {
		cmScroller.scrollTo({ top: targetTop });
	}

	if (preview) {
		preview.scrollTop = position === "top" ? 0 : preview.scrollHeight;
	}
}

export function extractMessageIdFromSource(source: string): string {
	const newline = source.indexOf("\n");
	const firstLine = newline === -1 ? source : source.slice(0, newline);

	const colon = firstLine.indexOf(":");
	if (colon === -1) {
		throw new Error("Missing ':' in first line.");
	}

	const identifier = firstLine.slice(0, colon).trim();
	const value = firstLine.slice(colon + 1).trim();

	if (identifier !== "id" || !value) {
		throw new Error("First line must be 'id: ...'");
	}

	return value;
}

// third element: ids used by more than one block. The map can only keep one of them, so the
// others are invisible to everything downstream until the user renumbers the file
export function parseMessages(source: string): [Map<string, MessageEntry>, number, string[]] {

	const messages = new Map<string, MessageEntry>();
	const duplicateIds = new Set<string>();
	const lines = source.split("\n");
	let insideBlock = false;
	let currentBlock: string[] = [];
	let currentStartLine = 0;
	let currentLastLine = -1;
	let pinnedMessageCounter = 0;

	for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
		const line = lines[lineNumber];
		// only the index guard - an EMPTY line must reach currentBlock below, it carries the
		// markdown paragraph structure of the body (see DEVELOPMENT.md)
		if (line === undefined) continue;

		if (!insideBlock && line.trim() === "````chat-message") {
			insideBlock = true;
			currentBlock = [];
			currentStartLine = lineNumber;
			continue;
		}

		if (insideBlock && line.trim() === "````") {

			insideBlock = false;
			currentLastLine = lineNumber;

			try {
				const rawMessage = currentBlock.join("\n");
				const message = Message.fromString(rawMessage);

				if (messages.has(message.header.id)) {
					duplicateIds.add(message.header.id);
				}

				messages.set(
					message.header.id,
					{
						id: message.header.id,
						message,
						startLine: currentStartLine,
						endLine: currentLastLine
					}
				);

				if (message.header.extra.pinned === "true") {
					pinnedMessageCounter += 1;
				}

			} catch (e) {
				console.warn(
					"Failed to parse chat message",
					e
				);
			}

			continue;
		}

		if (insideBlock) {
			currentBlock.push(line);
		}
	}

	return [messages, pinnedMessageCounter, Array.from(duplicateIds)];
}

/* Every block in file order, duplicates included - which is what separates this from
   parseMessages, whose map holds only one block per id. Only the renumber needs it. */
export function findMessageBlocks(source: string): MessageBlock[] {

	const blocks: MessageBlock[] = [];
	const lines = source.split("\n");
	let insideBlock = false;
	let currentBlock: string[] = [];
	let currentStartLine = 0;

	for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
		const line = lines[lineNumber];
		if (line === undefined) continue;

		if (!insideBlock && line.trim() === "````chat-message") {
			insideBlock = true;
			currentBlock = [];
			currentStartLine = lineNumber;
			continue;
		}

		if (insideBlock && line.trim() === "````") {
			insideBlock = false;

			/* Searched across the header rather than read off the first line the way
			   extractMessageIdFromSource does: Header.fromLines accepts the keys in any order,
			   so a hand-written block can carry its id below reply_to - and this runs on files
			   that were edited by hand. Header only, since a body line may start with "id:". */
			const headerEnd = currentBlock.indexOf("~~~");
			const header = headerEnd === -1 ? currentBlock : currentBlock.slice(0, headerEnd);
			const id = header.find(l => l.trimStart().startsWith("id:"))
				?.trimStart().slice("id:".length).trim();

			// a block with no readable id can't be renumbered, and must not stop the rest
			if (id) {
				blocks.push({ id, startLine: currentStartLine, endLine: lineNumber });
			}

			continue;
		}

		if (insideBlock) currentBlock.push(line);
	}

	return blocks;
}

export interface RenumberResult {
	lines: string[];		// the whole document, renumbered
	firstBlockLine: number;	// the write starts here, so the frontmatter is never rewritten
	blockCount: number;
	newIds: Map<string, string>;	// old id -> new id, for the pending reply target
	droppedReplies: number;
}

/* The renumber itself: every message gets its position in the file as its id, and every
   reply_to is rewritten to match. Kept pure and out of recalculateMessageIds because it is the
   one transform that rewrites a whole user file at once - so it is the one that most needs to be
   testable without a vault behind it.

   Header lines are patched in place, not round-tripped through Message.toString(): re-serialising
   reorders header keys and renormalises bodies, turning a renumber into a whole-file diff.

   Returns undefined for a file with no message blocks, which is the caller's cue to say so. */
export function renumberMessageIds(text: string): RenumberResult | undefined {

	// every block, not the message map - a duplicated id keeps only one entry there
	const blocks = findMessageBlocks(text);
	const firstBlock = blocks[0];
	if (!firstBlock) return undefined;

	// first occurrence wins, so a duplicated id resolves to the earlier of the two
	const newIds = new Map<string, string>();
	blocks.forEach((block, index) => {
		if (!newIds.has(block.id)) newIds.set(block.id, String(index + 1));
	});

	const lines = text.split("\n");
	let droppedReplies = 0;

	// last block first, so the line numbers of the earlier ones stay valid
	for (let i = blocks.length - 1; i >= 0; i--) {
		const block = blocks[i];
		if (!block) continue;

		const blockLines = lines.slice(block.startLine, block.endLine + 1);
		const headerEnd = blockLines.indexOf("~~~");
		if (headerEnd === -1) continue;

		// rebuilt rather than spliced in place, so dropping a line can't shift the ones
		// still to be read. Header only: a body line may well start with "id:"
		const header: string[] = [];

		for (const raw of blockLines.slice(0, headerEnd)) {
			// trimStart to match findMessageBlocks - if one accepted an indented key and
			// the other didn't, that block would keep its old id and collide
			const current = raw.trimStart();

			if (current.startsWith("id:")) {
				header.push(`id: ${String(i + 1)}`);
				continue;
			}

			if (current.startsWith("reply_to:")) {
				const target = newIds.get(current.slice("reply_to:".length).trim());

				// the target is gone, and its old number would now name an unrelated
				// message, since the ids below are 1..N
				if (target === undefined) {
					droppedReplies += 1;
					continue;
				}

				header.push(`reply_to: ${target}`);
				continue;
			}

			header.push(raw);
		}

		lines.splice(
			block.startLine,
			block.endLine - block.startLine + 1,
			...header,
			...blockLines.slice(headerEnd)
		);
	}

	return {
		lines,
		firstBlockLine: firstBlock.startLine,
		blockCount: blocks.length,
		newIds,
		droppedReplies
	};
}

/* Every html container the file is currently rendered in - one per open leaf. Deduped, since
   previewMode's container lives *inside* contentEl and keeping both would find every row twice.
   Always an array, so "not open anywhere" is an empty loop rather than a branch. */
export function getActiveContainers(app: App, file: TAbstractFile): HTMLElement[] {

	const leaves = app.workspace.getLeavesOfType("markdown");

	const containers: HTMLElement[] = [];
	for (const leaf of leaves) {
		const view = leaf.view;

		if (!(view instanceof MarkdownView)) continue;
		if (view.file?.path !== file.path) continue;

		for (const maybe of [view.previewMode?.containerEl, view.contentEl]) {
			if (!maybe?.instanceOf(HTMLElement)) continue;
			const candidate: HTMLElement = maybe;

			// keep only the outermost of any nested pair
			if (containers.some(existing => existing.contains(candidate))) continue;
			for (let i = containers.length - 1; i >= 0; i--) {
				const existing = containers[i];
				if (existing && candidate.contains(existing)) containers.splice(i, 1);
			}

			containers.push(candidate);
		}
	}

	return containers;
}

/* The embeds a row is rendered in: canvas cards, embeds in other notes and hover popovers all
   use Obsidian's embed component, whose root carries `markdown-embed`. None of them is a leaf
   of the file, so getActiveContainers can't reach them; each needs the file's styles on its
   own root. The closest one, so a chat embedded in another chat's message gets its own. */
export function embedHostOf(row: HTMLElement): HTMLElement | null {
	const host = row.closest(".markdown-embed");
	return host?.instanceOf(HTMLElement) ? host : null;
}

// every embed the file currently has rows in
export function getEmbedHosts(app: App, file: TAbstractFile): HTMLElement[] {
	const hosts = new Set<HTMLElement>();
	for (const row of rowsFor(app, file.path)) {
		const host = embedHostOf(row);
		if (host) hosts.add(host);
	}
	return Array.from(hosts);
}

// paths of every chat file with a row on screen anywhere, embeds included
export function getRenderedChatPaths(app: App): Set<string> {
	const paths = new Set<string>();
	for (const doc of chatDocuments(app)) {
		for (const row of Array.from(doc.querySelectorAll(".chat-message-row[data-chat-src]"))) {
			if (row.instanceOf(HTMLElement) && row.dataset.chatSrc) paths.add(row.dataset.chatSrc);
		}
	}
	return paths;
}

/* The rendered rows of a chat file, found by querying rather than by remembering nodes. A
   message has one row per place it is rendered, and rows come and go as the view scrolls, so a
   stored reference goes stale while a query is right by construction.

   Searched from the document down, NOT from the leaf containers the file is open in: Obsidian
   renders chat blocks in more places than those (embeds, hover popovers, canvas cards, popout
   windows) and a sweep that misses one leaves a stray row behind. `data-chat-src` is what keeps
   that correct - it pins each row to the note that owns it, so an embedded chat's rows never
   answer for the host's ids. */
function rowsFor(app: App, sourcePath: string, msgId?: string): HTMLElement[] {
	const selector = msgId === undefined
		? `.chat-message-row[data-msg-id][data-chat-src="${CSS.escape(sourcePath)}"]`
		: `.chat-message-row[data-msg-id="${CSS.escape(msgId)}"][data-chat-src="${CSS.escape(sourcePath)}"]`;

	const rows: HTMLElement[] = [];

	for (const doc of chatDocuments(app)) {
		for (const row of Array.from(doc.querySelectorAll(selector))) {
			if (row.instanceOf(HTMLElement)) rows.push(row);
		}
	}

	return rows;
}

/* Every document the workspace renders into. A popout window is a separate `window` with its
   own document - not an iframe - so it is reached through the leaves that live in it rather
   than by scanning the main document. */
function chatDocuments(app: App): Document[] {
	const docs = new Set<Document>([document]);

	app.workspace.iterateAllLeaves(leaf => {
		const doc = leaf.view?.containerEl?.ownerDocument;
		if (doc) docs.add(doc);
	});

	return Array.from(docs);
}

// every rendered row for one message
export function findMessageRows(app: App, file: TFile, msgId: string): HTMLElement[] {
	return rowsFor(app, file.path, msgId);
}

/* A row in the subview you are NOT in is still in the DOM - Obsidian keeps both mounted and
   hides the inactive one - so `isConnected` does not mean "on the page". Anything under a
   display:none ancestor has a null offsetParent, and scrolling or flashing it is invisible. */
export function isRowRendered(row: HTMLElement): boolean {
	return row.isConnected && row.offsetParent !== null;
}

// the scroller a row is painted in; rows of the same file in another pane, or in the hidden
// subview, belong to a different one
export function rowScroller(el: HTMLElement): Element | null {
	return el.closest(".cm-scroller, .markdown-preview-view");
}

/* All rendered rows of a file, grouped by the scroller they live in and keyed by message id.
   Grouped because geometry is per scroller: a measure-then-animate pass has to compare each
   row against others it actually shares a layout with, not across leaves. */
export function collectMessageRows(app: App, file: TFile): Map<string, HTMLElement[]>[] {
	const byScroller = new Map<Element | null, Map<string, HTMLElement[]>>();

	for (const row of rowsFor(app, file.path)) {
		const id = row.dataset.msgId;
		if (id === undefined) continue;

		const scroller = rowScroller(row);

		let byId = byScroller.get(scroller);
		if (!byId) {
			byId = new Map<string, HTMLElement[]>();
			byScroller.set(scroller, byId);
		}

		const existing = byId.get(id);
		if (existing) existing.push(row);
		else byId.set(id, [row]);
	}

	return Array.from(byScroller.values());
}

// the clipboard can refuse, e.g. while Obsidian isn't focused - reported, never left silent
export async function copyText(text: string, noticeText: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
	} catch (err) {
		console.error("Failed to copy to the clipboard", err);
		new Notice("Could not copy");
		return false;
	}

	new Notice(noticeText);
	return true;
}
