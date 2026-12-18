import { App, debounce, normalizePath } from "obsidian";
import { FetchedPreview } from "./fetch";
import { PreviewEntry, imageFileName, parseIndex, serializeIndex } from "./cache-index";
import { needsShrinking, shrinkImage } from "./shrink";

/* Fetched previews, stored in the vault so a preview is fetched once and survives the page
   going away. The folder starts with a dot, so Obsidian doesn't index it: it stays out of the
   file explorer, search and the graph. That is also why everything here goes through the
   adapter rather than the Vault API, which only sees indexed files. */
export const CACHE_FOLDER = ".chat-notes/link-previews";
const INDEX_FILE = `${CACHE_FOLDER}/index.json`;

const SAVE_DELAY_MS = 1000;

export class PreviewCache {
	private entries = new Map<string, PreviewEntry>();
	private loading: Promise<void> | null = null;
	// URLs whose stored image is being shrunk, so two cards loading it don't both start
	private shrinking = new Set<string>();
	private readonly saveSoon = debounce(() => { void this.save(); }, SAVE_DELAY_MS, true);

	constructor(private app: App) {}

	// read once, on the first preview that needs it, never at startup
	load(): Promise<void> {
		this.loading ??= this.read();
		return this.loading;
	}

	get(url: string): PreviewEntry | undefined {
		return this.entries.get(url);
	}

	imageSrc(entry: PreviewEntry): string | null {
		return entry.image
			? this.app.vault.adapter.getResourcePath(normalizePath(`${CACHE_FOLDER}/${entry.image}`))
			: null;
	}

	async store(url: string, preview: FetchedPreview): Promise<PreviewEntry> {
		await this.ensureFolder();

		const entry: PreviewEntry = { title: preview.title, site: preview.site, fetched: Date.now() };
		if (preview.image) {
			const shrunk = await shrinkImage(preview.image.data, preview.image.extension);
			const image = shrunk ?? preview.image;
			const name = imageFileName(url, image.extension);
			await this.app.vault.adapter.writeBinary(`${CACHE_FOLDER}/${name}`, image.data);
			entry.image = name;
			if (shrunk) {
				entry.width = shrunk.width;
				entry.height = shrunk.height;
			}
		}

		this.entries.set(url, entry);
		this.saveSoon();
		return entry;
	}

	// the size an image turned out to have when shown; one stored larger than MAX_IMAGE_SIDE
	// (by an older version) is shrunk now, once
	setImageSize(url: string, width: number, height: number) {
		const entry = this.entries.get(url);
		if (!entry) return;
		if (entry.width !== width || entry.height !== height) {
			entry.width = width;
			entry.height = height;
			this.saveSoon();
		}
		if (needsShrinking(width, height)) void this.shrinkStored(url, entry);
	}

	private async shrinkStored(url: string, entry: PreviewEntry) {
		const old = entry.image;
		if (!old || this.shrinking.has(url)) return;
		this.shrinking.add(url);
		try {
			const path = `${CACHE_FOLDER}/${old}`;
			const shrunk = await shrinkImage(await this.app.vault.adapter.readBinary(path), old.split(".").pop() ?? "");
			// the entry was refetched or cleared meanwhile
			if (!shrunk || this.entries.get(url) !== entry || entry.image !== old) return;

			const name = imageFileName(url, shrunk.extension);
			await this.app.vault.adapter.writeBinary(`${CACHE_FOLDER}/${name}`, shrunk.data);
			if (name !== old) await this.app.vault.adapter.remove(path);

			entry.image = name;
			entry.width = shrunk.width;
			entry.height = shrunk.height;
			this.saveSoon();
		} catch (error) {
			console.error("Chat Notes: could not shrink a stored preview image", error);
		} finally {
			this.shrinking.delete(url);
		}
	}

	markFailed(url: string) {
		this.entries.set(url, { title: "", site: "", fetched: Date.now(), failed: true });
		this.saveSoon();
	}

	async clear() {
		await this.load();
		this.saveSoon.cancel();
		this.entries.clear();
		if (await this.app.vault.adapter.exists(CACHE_FOLDER)) {
			await this.app.vault.adapter.rmdir(CACHE_FOLDER, true);
		}
	}

	// on unload: a pending save would otherwise be lost
	flush() {
		this.saveSoon.run();
	}

	private async read() {
		try {
			if (await this.app.vault.adapter.exists(INDEX_FILE)) {
				this.entries = parseIndex(await this.app.vault.adapter.read(INDEX_FILE));
			}
		} catch (error) {
			console.error("Chat Notes: could not read the link preview cache", error);
		}
	}

	private async save() {
		try {
			await this.ensureFolder();
			await this.app.vault.adapter.write(INDEX_FILE, serializeIndex(this.entries));
		} catch (error) {
			console.error("Chat Notes: could not save the link preview cache", error);
		}
	}

	private async ensureFolder() {
		if (!(await this.app.vault.adapter.exists(CACHE_FOLDER))) {
			await this.app.vault.adapter.mkdir(CACHE_FOLDER);
		}
	}
}
