import { App, debounce, normalizePath } from "obsidian";
import { FetchedPreview } from "./fetch";
import { PreviewEntry, imageFileName, parseIndex, serializeIndex } from "./cache-index";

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
			const name = imageFileName(url, preview.image.extension);
			await this.app.vault.adapter.writeBinary(`${CACHE_FOLDER}/${name}`, preview.image.data);
			entry.image = name;
		}

		this.entries.set(url, entry);
		this.saveSoon();
		return entry;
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
