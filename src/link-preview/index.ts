import { Component } from "obsidian";
import type ChatNotesPlugin from "../main";
import { PreviewCache } from "./cache";
import { CARD_CLASS, createPreviewCard } from "./card";
import { fetchPreview } from "./fetch";
import { findPreviewUrls } from "./urls";

/* Link previews are drawn at render time, on top of the rendered message: the note itself is
   never changed. A link keeps being an ordinary link in the file, and turning the setting off
   brings back exactly what was there before.

   Every rendered message body with links is kept as a "slot", so a preview that arrives later
   (from a send, the fetch command or the automatic fetch) can be painted into rows already on
   screen. A slot is dropped when its block's render child unloads. */

// fetches in flight at once, across all chats
const MAX_CONCURRENT_FETCHES = 3;

// a paragraph made of nothing but previewed links is hidden, so only the cards show
const HIDDEN_SOURCE_CLASS = "chat-link-preview-source";

export class LinkPreviews {
	readonly cache: PreviewCache;
	private slots = new Map<HTMLElement, string[]>();
	private inFlight = new Map<string, Promise<boolean>>();
	private active = 0;
	private waiting: (() => void)[] = [];

	constructor(private plugin: ChatNotesPlugin) {
		this.cache = new PreviewCache(plugin.app);
	}

	private get enabled(): boolean {
		return this.plugin.settings.showLinkPreviews;
	}

	// called with each rendered message body; `owner` is the block's render child
	decorate(content: HTMLElement, body: string, owner: Component) {
		const urls = findPreviewUrls(body);
		if (urls.length === 0) {
			this.slots.delete(content);
			return;
		}

		this.slots.set(content, urls);
		// only if still ours: an edit re-renders into the same element under a new owner
		owner.register(() => {
			if (this.slots.get(content) === urls) this.slots.delete(content);
		});

		if (!this.enabled) return;
		void this.paint(content).then(() => {
			if (!this.plugin.settings.autoFetchLinkPreviews) return;
			const missing = urls.filter(url => !this.cache.get(url));
			if (missing.length > 0) void this.fetch(missing);
		});
	}

	// every slot again, e.g. after the setting was switched or the cache cleared
	repaintAll() {
		for (const content of this.slots.keys()) void this.paint(content);
	}

	/* Fetches and stores the previews for `urls`, painting each into the rows showing it as
	   soon as it lands. Cached URLs are skipped; failed ones only with `retryFailed`. Resolves
	   to the number of previews added. */
	async fetch(urls: string[], options?: { retryFailed?: boolean; onProgress?: () => void }): Promise<number> {
		await this.cache.load();

		const results = await Promise.all(urls.map(async url => {
			const known = this.cache.get(url);
			const added = known && !(known.failed && options?.retryFailed)
				? false
				: await this.fetchOne(url);
			options?.onProgress?.();
			return added;
		}));

		return results.filter(Boolean).length;
	}

	async clearCache() {
		await this.cache.clear();
		this.repaintAll();
	}

	unload() {
		this.cache.flush();
		this.slots.clear();
	}

	// one request per URL at a time, however many rows or callers ask for it
	private fetchOne(url: string): Promise<boolean> {
		let pending = this.inFlight.get(url);
		if (!pending) {
			pending = this.withSlot(async () => {
				const preview = await fetchPreview(url).catch(() => null);
				if (!preview) {
					this.cache.markFailed(url);
					return false;
				}
				await this.cache.store(url, preview);
				return true;
			}).finally(() => this.inFlight.delete(url));
			this.inFlight.set(url, pending);
		}

		return pending.then(added => {
			if (added) this.repaintUrl(url);
			return added;
		});
	}

	private repaintUrl(url: string) {
		for (const [content, urls] of this.slots) {
			if (urls.includes(url)) void this.paint(content);
		}
	}

	private async withSlot<T>(task: () => Promise<T>): Promise<T> {
		if (this.active >= MAX_CONCURRENT_FETCHES) {
			await new Promise<void>(resolve => this.waiting.push(resolve));
		}
		this.active++;
		try {
			return await task();
		} finally {
			this.active--;
			this.waiting.shift()?.();
		}
	}

	/* Idempotent: clears whatever an earlier paint added, then places a card for every cached
	   URL right after the block its link sits in (or at the end, when the link isn't found in
	   the rendered markdown). Everything after the cache load is synchronous, so two paints
	   of the same slot can't interleave. */
	private async paint(content: HTMLElement) {
		await this.cache.load();

		content.querySelectorAll(`:scope > .${CARD_CLASS}`).forEach(card => card.remove());
		content.querySelectorAll(`:scope > .${HIDDEN_SOURCE_CLASS}`).forEach(el => el.removeClass(HIDDEN_SOURCE_CLASS));

		const urls = this.slots.get(content);
		if (!urls || !this.enabled) return;

		const anchors = Array.from(content.querySelectorAll<HTMLAnchorElement>("a.external-link"));
		const lastCardAfter = new Map<Element, Element>();
		const previewed = new Set<string>();

		for (const url of urls) {
			const entry = this.cache.get(url);
			if (!entry || entry.failed) continue;

			const card = createPreviewCard(url, entry, this.cache.imageSrc(entry));
			const anchor = anchors.find(a => sameUrl(a.getAttribute("href"), url));
			const block = anchor ? topLevelBlock(content, anchor) : null;

			if (block) {
				(lastCardAfter.get(block) ?? block).after(card);
				lastCardAfter.set(block, card);
			} else {
				content.appendChild(card);
			}
			previewed.add(url);
		}

		for (const block of lastCardAfter.keys()) {
			if (block.tagName === "P" && onlyLinks(block, previewed)) block.addClass(HIDDEN_SOURCE_CLASS);
		}
	}
}

function topLevelBlock(content: HTMLElement, node: Element): Element | null {
	let current: Element | null = node;
	while (current && current.parentElement !== content) current = current.parentElement;
	return current;
}

// nothing in the paragraph but previewed links, line breaks and whitespace
function onlyLinks(paragraph: Element, previewed: Set<string>): boolean {
	return Array.from(paragraph.childNodes).every(node => {
		if (node.nodeType === Node.TEXT_NODE) return !node.textContent?.trim();
		// nodeType rather than instanceof: in a popout window the element belongs to another
		// window's HTMLElement
		if (node.nodeType !== Node.ELEMENT_NODE) return false;
		const el = node as Element;
		if (el.tagName === "BR") return true;
		const href = el.tagName === "A" ? el.getAttribute("href") : null;
		return href !== null && Array.from(previewed).some(url => sameUrl(href, url));
	});
}

// the renderer may re-encode a URL, e.g. spaces or non-ASCII characters
function sameUrl(href: string | null, url: string): boolean {
	if (!href) return false;
	if (href === url) return true;
	try {
		return new URL(href).href === new URL(url).href;
	} catch {
		return false;
	}
}
