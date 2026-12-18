import { setIcon } from "obsidian";
import { copyText } from "../util";
import { PreviewEntry } from "./cache-index";

export const CARD_CLASS = "chat-link-preview";

// width / height from which an image is shown as a banner; YouTube and og:image cards are
// about 1.8-1.9, so this leaves them a banner while 4:3 and squarer become a thumbnail
const WIDE_IMAGE_RATIO = 1.5;

/* The preview card: image, title and site. Selecting it opens the link, the button copies
   it. Clicks stop here so Live Preview doesn't take them as a click into the block's source. */
export function createPreviewCard(
	url: string,
	entry: PreviewEntry,
	imageSrc: string | null,
	onImageSize: (width: number, height: number) => void
): HTMLElement {
	const card = createDiv({ cls: CARD_CLASS });

	const link = card.createEl("a", {
		cls: "chat-link-preview-link",
		href: url,
		attr: { target: "_blank", rel: "noopener nofollow", "aria-label": url },
	});
	link.addEventListener("click", event => {
		event.preventDefault();
		event.stopPropagation();
		window.open(url, "_blank");
	});

	if (imageSrc) {
		const image = link.createEl("img", { cls: "chat-link-preview-image", attr: { src: imageSrc, alt: "" } });
		// a cached file that went missing: show the card without it rather than a broken icon
		image.addEventListener("error", () => image.remove(), { once: true });

		/* Only wide images (video stills, article banners) work as a full-width banner; a
		   square logo or a portrait photo would be cropped to a strip. Those become a
		   thumbnail beside the text, uncropped.

		   With a known size, the layout and the image's box are set before it loads, so a
		   re-render (a reaction, an edit) doesn't collapse the card for a frame. Otherwise
		   it is decided on load, and the size kept for next time. */
		const layout = (width: number, height: number) => {
			card.toggleClass("is-thumbnail", width / height < WIDE_IMAGE_RATIO);
		};
		if (entry.width && entry.height) {
			image.setAttrs({ width: entry.width, height: entry.height });
			layout(entry.width, entry.height);
		}
		image.addEventListener("load", () => {
			const { naturalWidth: width, naturalHeight: height } = image;
			if (width <= 0 || height <= 0) return;
			layout(width, height);
			onImageSize(width, height);
		}, { once: true });
	}

	const text = link.createDiv({ cls: "chat-link-preview-text" });
	text.createDiv({ cls: "chat-link-preview-title", text: entry.title });
	text.createDiv({ cls: "chat-link-preview-site", text: entry.site });

	const copy = card.createEl("button", {
		cls: "chat-link-preview-copy clickable-icon",
		attr: { type: "button", "aria-label": "Copy link" },
	});
	setIcon(copy, "copy");
	copy.addEventListener("click", event => {
		event.preventDefault();
		event.stopPropagation();
		void copyText(url, "Copied link");
	});

	return card;
}
