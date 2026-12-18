import { MarkdownView, Notice, TFile } from "obsidian";
import type ChatNotesPlugin from "../main";
import { ConfirmModal } from "../modals";
import { parseMessages } from "../util";
import { CACHE_FOLDER } from "./cache";
import { findPreviewUrls } from "./urls";

export function registerLinkPreviewCommands(plugin: ChatNotesPlugin) {

	plugin.addCommand({
		id: "fetch-link-previews",
		name: "Fetch link previews in current chat note",
		checkCallback: (checking) => {
			const file = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.file;
			const canRun = !!file && plugin.getIsChatNote(file) && plugin.settings.showLinkPreviews;
			if (canRun && !checking) {
				void fetchForNote(plugin, file).catch(err => {
					console.error("Failed to fetch link previews", err);
					new Notice("Could not fetch the link previews");
				});
			}
			return canRun;
		},
	});

	plugin.addCommand({
		id: "clear-link-preview-cache",
		name: "Clear link preview cache",
		callback: () => {
			new ConfirmModal(plugin.app, {
				title: "Clear link preview cache?",
				body: `Every stored link preview is deleted from ${CACHE_FOLDER}. Your notes are not changed; previews show again once they are fetched again.`,
				confirmText: "Clear"
			}, () => {
				void plugin.linkPreviews.clearCache().then(
					() => new Notice("Link preview cache cleared"),
					err => {
						console.error("Failed to clear the link preview cache", err);
						new Notice("Could not clear the link preview cache");
					}
				);
			}).open();
		},
	});
}

/* For notes written before previews existed, archives and imports: every message's links
   that have no preview yet, or whose last fetch failed. Asks first, since it can be many
   requests. */
async function fetchForNote(plugin: ChatNotesPlugin, file: TFile) {
	const previews = plugin.linkPreviews;
	await previews.cache.load();

	const [messages] = parseMessages(await plugin.app.vault.cachedRead(file));
	const urls = new Set<string>();
	for (const { message } of messages.values()) {
		for (const url of findPreviewUrls(message.content)) {
			const entry = previews.cache.get(url);
			if (!entry || entry.failed) urls.add(url);
		}
	}

	if (urls.size === 0) {
		new Notice("Every link in this note already has a preview");
		return;
	}

	new ConfirmModal(plugin.app, {
		title: `Fetch ${urls.size} link preview(s)?`,
		body: `Each linked page is loaded once to read its title and preview image, which are stored in ${CACHE_FOLDER} in your vault. The note itself is not changed.`,
		confirmText: "Fetch"
	}, () => {
		const total = urls.size;
		let done = 0;
		const progress = new Notice(`Fetching link previews… 0/${total}`, 0);

		void previews.fetch(Array.from(urls), {
			retryFailed: true,
			onProgress: () => progress.setMessage(`Fetching link previews… ${++done}/${total}`)
		}).then(
			added => {
				progress.hide();
				new Notice(`Added ${added} of ${total} link preview(s)`);
			},
			err => {
				progress.hide();
				console.error("Failed to fetch link previews", err);
				new Notice("Could not fetch the link previews");
			}
		);
	}).open();
}
