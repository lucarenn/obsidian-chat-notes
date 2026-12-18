import { MarkdownRenderer, MarkdownRenderChild, MarkdownPostProcessorContext, setIcon, Notice, TFile, MarkdownView, Scope } from "obsidian";
import { ConfirmDeleteModal } from "./modals";
import { MessageEntry, CreateHTMLParams, CreateMenuParams } from "./types";
import { scrollDocument, isValidTimestamp, clampBackticks, copyText, TIMESTAMP_PLACEHOLDER } from "./util";
import { computeStickyOffset, registerSticky, DEFAULT_TOP_INSET, StickyInsets } from "./sticky";
import { Reaction, readReactions } from "./reactions";
import { findPreviewUrls } from "./link-preview/urls";
import type ChatNotesPlugin from "./main";


export function createChatInput(plugin: ChatNotesPlugin) {
	const container = createDiv("chat-input-container");

	// shown above the input row while a reply is pending
	const replyBanner = container.createDiv("chat-input-reply-banner");

	const replyIcon = replyBanner.createSpan("chat-input-reply-banner-icon");
	setIcon(replyIcon, "corner-up-left");

	const replyText = replyBanner.createSpan("chat-input-reply-banner-text");

	const replyCancelBtn = replyBanner.createEl("button", {
		cls: "chat-input-reply-cancel-btn"
	});
	replyCancelBtn.type = "button";
	replyCancelBtn.setAttribute("aria-label", "Cancel reply");
	setIcon(replyCancelBtn, "x");
	replyCancelBtn.addEventListener("click", (e) => {
		e.stopPropagation();
		void plugin.handleCancelReply();
	});

	// collapsible header row: overrides the author/timestamp of the next sent message.
	// Collapsed to a slim "···" affordance; see the reveal wiring below for when it opens.
	const headerArea = container.createDiv("chat-input-header-area");

	const expander = headerArea.createEl("button", {
		cls: "chat-input-expander"
	});
	expander.type = "button";
	expander.textContent = "···";
	expander.setAttribute("aria-label", "Message header options");
	expander.setAttribute("aria-expanded", "false");

	const extraRow = headerArea.createDiv("chat-input-extra-row");

	// native <input list=...> combobox: accepts a new name as free text while offering the
	// file's existing authors as a dropdown
	const authorField = extraRow.createDiv("chat-input-extra-field");
	authorField.createEl("label", {
		cls: "chat-input-extra-label",
		text: "Author"
	});

	const authorInput = authorField.createEl("input", {
		cls: "chat-input-extra-input"
	});
	authorInput.type = "text";

	const authorList = authorField.createEl("datalist");
	authorList.id = `chat-author-list-${Date.now().toString(36)}`;
	authorInput.setAttribute("list", authorList.id);

	const timeField = extraRow.createDiv("chat-input-extra-field chat-input-extra-field-time");
	timeField.createEl("label", {
		cls: "chat-input-extra-label",
		text: "Time"
	});

	const timeInput = timeField.createEl("input", {
		cls: "chat-input-extra-input"
	});
	timeInput.type = "text";
	timeInput.placeholder = TIMESTAMP_PLACEHOLDER;

	// holds the row open past the hover while a field has focus or holds a value
	const updateHeaderAreaState = () => {
		const hasValue =
			authorInput.value.trim() !== "" || timeInput.value.trim() !== "";
		// the fields only, not the whole area: clicking "···" focuses it, and counting that
		// as focus would make the button dismiss its own click (see expander.onclick)
		const hasFocus = extraRow.contains(document.activeElement);

		headerArea.classList.toggle("is-active", hasValue || hasFocus);
	};

	const setHeaderAreaPinned = (pinned: boolean) => {
		headerArea.classList.toggle("is-pinned", pinned);
		expander.setAttribute("aria-expanded", String(pinned));
	};

	// counterpart to .is-active: closes a row a typed override would otherwise hold open
	// forever, without clearing what was typed
	const setHeaderAreaCollapsed = (collapsed: boolean) => {
		headerArea.classList.toggle("is-collapsed", collapsed);
		if (!collapsed) headerArea.classList.remove("is-dismissing");
	};

	// dismissing by click happens with the pointer inside the area, where the hover peek
	// would keep the row open - .is-dismissing suspends the peek until the pointer leaves
	headerArea.addEventListener("pointerleave", () =>
		headerArea.classList.remove("is-dismissing"));

	expander.onclick = (e) => {
		e.stopPropagation();

		// clicking while the row is held open by anything but hover reads as "close this",
		// so the button only ever pins when there is nothing to dismiss
		const stickyOpen =
			headerArea.classList.contains("is-pinned") ||
			headerArea.classList.contains("is-active");

		if (headerArea.classList.contains("is-collapsed")) {
			setHeaderAreaCollapsed(false);
			setHeaderAreaPinned(true);
			return;
		}

		if (stickyOpen) {
			setHeaderAreaPinned(false);
			setHeaderAreaCollapsed(true);
			headerArea.classList.add("is-dismissing");
			// a focused field inside the now-hidden row would swallow every keystroke
			if (extraRow.contains(document.activeElement)) textarea.focus();
			return;
		}

		setHeaderAreaPinned(true);
	};

	headerArea.addEventListener("focusin", updateHeaderAreaState);
	// focusout fires before the next element takes focus, so re-check on the following tick
	headerArea.addEventListener("focusout", () => window.setTimeout(updateHeaderAreaState, 0));

	authorInput.addEventListener("input", updateHeaderAreaState);

	timeInput.addEventListener("input", () => {
		const value = timeInput.value.trim();
		// flagged, never rejected - an odd timestamp still beats blocking the send
		timeInput.classList.toggle("is-invalid", value !== "" && !isValidTimestamp(value));
		updateHeaderAreaState();
	});

	// suggestions and placeholder are pulled fresh each time the row opens: both shift as
	// messages are added, files switched or YAML edited
	const refreshHeaderFields = async () => {
		// the file this input is mounted for, never the focused one - the two disagree when
		// focus sits in a sidebar or a second markdown leaf
		const file = plugin.currentFile;
		if (!file) return;

		const context = await plugin.getArchiveContext(file);

		authorList.empty();
		for (const name of context.authors) {
			authorList.createEl("option", { attr: { value: name } });
		}

		authorInput.placeholder = context.resolveDefaultAuthor() || "Author";
	};

	headerArea.addEventListener("pointerenter", () => void refreshHeaderFields());
	authorInput.addEventListener("focus", () => void refreshHeaderFields());

	const resetHeaderFields = () => {
		authorInput.value = "";
		timeInput.value = "";
		timeInput.classList.remove("is-invalid");
		// nothing left to hold the row open, so the dismissal has nothing left to suppress
		setHeaderAreaCollapsed(false);
		updateHeaderAreaState();
	};

	// textarea + send button, kept in their own row so the reply banner can sit above them
	const inputRow = container.createDiv("chat-input-row");

	const textarea = inputRow.createEl("textarea", {
		cls: "chat-input"
	});
	textarea.setAttribute("aria-label", "Message");

	const resizeInput = () => {
		const maxHeight = plugin.settings.inputMaxHeight;
		// "auto" first so scrollHeight reports the content height rather than the current one
		textarea.setCssStyles({ height: "auto" });
		textarea.setCssStyles({ height: `${Math.min(textarea.scrollHeight, maxHeight)}px` });
	};

	textarea.oninput = () => {
		if (plugin.currentFile) {
			plugin.getChatNote(plugin.currentFile).inputCache = textarea.value;
		}
		resizeInput();
	};

	// set the baseline height immediately, so the field isn't collapsed for an instant
	resizeInput();

	const sendMessage = async () => {
		// see refreshHeaderFields: the input's own file, so a send can't land in another note
		const file = plugin.currentFile;
		if (!file) return;

		// clamped here rather than while typing: rewriting the textarea on every keystroke
		// would eat the fourth backtick out from under someone still opening a code fence
		const value = clampBackticks(textarea.value.trim());
		if (!value) return;

		// empty string -> undefined, so appendMessage falls back to the configured default
		await plugin.appendMessage(file, value, {
			author: authorInput.value.trim() || undefined,
			timestamp: timeInput.value.trim() || undefined
		});

		// in the background: the message is already written and never waits on the network
		void fetchSentPreviews(plugin, file, value);

		textarea.value = "";
		plugin.getChatNote(file).inputCache = "";
		resizeInput();

		// header overrides apply to the message they were typed for and nothing after it
		resetHeaderFields();

		// a pending reply only applies to the message it was just sent with
		void plugin.handleCancelReply(file);

		if (plugin.getConfigCache(file).scrollOnSend) {
			plugin.scrollToBottomAfterSend(file);
		}
	};

	// keyboard route into the header overrides: Mod+Up opens the row and focuses Author,
	// Mod+Up / Escape from a field closes it. Pins rather than merely focusing, so the row
	// stays open if the user then clicks away.
	const openHeaderArea = () => {
		setHeaderAreaPinned(true);
		// focusing the author field also refreshes the suggestions/placeholder (see above)
		authorInput.focus();
		authorInput.select();
	};

	const closeHeaderArea = () => {
		setHeaderAreaPinned(false);
		// same dismissal the "···" button performs, so the row really closes even with a
		// value typed - the keyboard route would otherwise be a no-op in exactly that case
		setHeaderAreaCollapsed(true);
		textarea.focus();
	};

	/* What is currently on the keymap. Tracked rather than pushed and popped blind, because
	   the teardown below has to know: removing a focused element from the DOM fires no blur,
	   so unloading the plugin while the input has focus would strand a scope that goes on
	   swallowing Mod+Enter / Mod+Up for the rest of the session. */
	const pushed = new Set<Scope>();

	const pushScope = (scope: Scope) => {
		if (pushed.has(scope)) return;
		pushed.add(scope);
		plugin.app.keymap.pushScope(scope);
	};

	const popScope = (scope: Scope) => {
		if (!pushed.delete(scope)) return;
		plugin.app.keymap.popScope(scope);
	};

	// Obsidian's global hotkey scope can swallow these before a plain keydown listener sees
	// them; pushing our own scope while the input is focused makes our binding win.
	// Mod+Up needs this doubly: it is bound globally to "Scroll to Top".
	const sendScope = new Scope(plugin.app.scope);
	sendScope.register(["Mod"], "Enter", () => {
		void sendMessage();
		return false; // auto preventDefault, stops a newline from being inserted
	});
	sendScope.register(["Mod"], "ArrowUp", () => {
		openHeaderArea();
		return false;
	});
	textarea.addEventListener("focus", () => pushScope(sendScope));
	textarea.addEventListener("blur", () => popScope(sendScope));

	const headerScope = new Scope(plugin.app.scope);
	headerScope.register(["Mod"], "ArrowUp", () => {
		closeHeaderArea();
		return false;
	});
	headerScope.register([], "Escape", () => {
		closeHeaderArea();
		return false;
	});

	for (const field of [authorInput, timeInput]) {
		// blur always fires before the next element's focus, so moving between the two
		// fields pops and re-pushes in order rather than stacking the scope twice
		field.addEventListener("focus", () => {
			pushScope(headerScope);
			// deliberately back in the row, so an earlier dismissal no longer applies
			setHeaderAreaCollapsed(false);
		});
		field.addEventListener("blur", () => popScope(headerScope));
	}

	const teardown = () => {
		for (const scope of Array.from(pushed)) popScope(scope);
	};

	const button = inputRow.createEl("button");
	button.className = "chat-send-button";
	button.type = "button";
	button.setAttribute("aria-label", "Send message");
	setIcon(button, "send");
	button.onclick = sendMessage;

	return {
		container,
		textarea,
		replyBanner,
		replyText,
		teardown
	};
}


/* The action elements each view carries, so they can be taken away again - Obsidian reclaims
   nothing added with addAction, so they would otherwise sit in the tab header of a note that
   is no longer a chat, and outlive the plugin itself. Keyed by view in a WeakMap: the view
   stays untyped, and the entry goes when the view is collected. */
const viewActions = new WeakMap<MarkdownView, Map<string, HTMLElement>>();

// keyed by icon, so each action's "already there?" guard is the map itself
function addViewAction(view: MarkdownView, icon: string, title: string, onPress: () => void) {
	let actions = viewActions.get(view);
	if (!actions) {
		actions = new Map();
		viewActions.set(view, actions);
	}

	if (actions.has(icon)) return;
	actions.set(icon, view.addAction(icon, title, onPress));
}

export function addScrollButtons(view: MarkdownView) {

	if (!view) return;

	addViewAction(view, "arrow-up", "Scroll to top", () => {
		scrollDocument(view, "top");
	});

	addViewAction(view, "arrow-down", "Scroll to bottom", () => {
		scrollDocument(view, "bottom");
	});
}


export function addPinButton(view: MarkdownView, onPress: ()=>void) {

	if (!view) return;

	addViewAction(view, "pin", "Show pinned messages", () => onPress());
}

export function addSearchButton(view: MarkdownView, onPress: ()=>void) {

	if (!view) return;

	addViewAction(view, "search", "Search messages", () => onPress());
}

// dropped when the view moves to a note that isn't a chat, and for every open view on unload
export function removeChatViewActions(view: MarkdownView) {
	const actions = viewActions.get(view);
	if (!actions) return;

	for (const action of actions.values()) action.remove();
	viewActions.delete(view);
}

/**
Create HTML elements for messages
*/
export function createElementsHTML({plugin, ctx, msg, author_text, context, onToggle, onPin, onReaction, onReactionPicker, onReplyToggle, syncReplyTarget, syncSearch, onScrollToReply} : CreateHTMLParams){

	// the row reserves a fixed gutter (via the bubble's margin, see styles.css) so the reply
	// button always has room inside the row's own box and can't be clipped by an ancestor's
	// overflow. Hover is bound to the row, making bubble+gutter+button one hover zone.
	const row = createDiv();
	row.className = "chat-message-row";

	/* How every later operation finds this message again. Nothing holds a reference to the
	   node: rows are unmounted and rebuilt constantly (scrolling, mode switches, re-renders)
	   and the same message has a separate row in every container the file is open in. The
	   source path distinguishes rows of an embedded chat note from the host's own. */
	row.dataset.msgId = msg.header.id;
	row.dataset.chatSrc = ctx.sourcePath;

	/* Baked into the node so the pinned-only filter is pure CSS (see .msg-pinned-only).
	   It cannot be a class toggled by a sweep: Live Preview unmounts blocks that scroll far
	   off screen and re-inserts the cached DOM without re-running this processor, so a sweep
	   would miss every row that isn't mounted at the time. */
	row.dataset.pinned = String(msg.header.extra.pinned === "true");

	/* The reply-target outline, also matched in styles.css. Unlike the pinned flag it can change
	   while the row is unmounted, so it is re-checked whenever the row comes back into view
	   (via registerSticky below) as well as set here. */
	const resyncReplyTarget = () => syncReplyTarget(row, msg.header.id);
	resyncReplyTarget();

	/* The search filter's data-search-match flag. Set here only: a query change re-syncs every
	   row the plugin has rendered, detached ones included (see syncSearchRows). */
	syncSearch(row, msg);

	const wrapper = createDiv();
	wrapper.className = "chat-message";

	const content = createDiv();
	content.className = "message-content";

	/* Create the action menu with edit, delete, copy and pin buttons */
	const { menu } = createMessageActionsMenu({
		plugin,
		ctx,
		msg,
		wrapper,
		content,
		onToggle,
		onPin,
		onReactionPicker
	});

	/* Create message header and add menu buttons to header */
	const header = createMessageHeader(`${author_text}`, `${msg.header.timestamp}`,  menu);

	/* Seamless banner shown when this message is a reply to another one. The target is resolved
	   here, at render, against the current model - nothing indexes replies and a delete carries
	   no bookkeeping. An unresolved one still gets a banner (see createReplyBanner). */
	const replyTargetId = msg.header.extra.reply_to;
	if (replyTargetId) {
		const banner = createReplyBanner(
			context.messageMap.get(replyTargetId),
			// this row, so the jump lands in the pane the click came from
			() => onScrollToReply(replyTargetId, row)
		);
		wrapper.append(banner);
	}

	wrapper.append(header, content);

	// hover button, spanning the full message height in the reserved gutter; its icon is
	// kept on screen while scrolling by attachStickyReplyIcon below
	const replyBtn = createEl("button");
	replyBtn.className = "msg-reply-btn";
	replyBtn.type = "button";
	replyBtn.setAttribute("aria-label", "Reply to message");
	replyBtn.addEventListener("click", (e) => {
		e.stopPropagation();
		onReplyToggle(msg.header.id);
	});

	const replyBtnIcon = createSpan();
	replyBtnIcon.className = "msg-reply-btn-icon";
	setIcon(replyBtnIcon, "reply");
	replyBtn.append(replyBtnIcon);

	attachStickyReplyIcon(row, replyBtn, replyBtnIcon, ctx);

	// author badge + speech-bubble tail in the gutter. Always built and revealed by the
	// container's msg-show-author-badges class (see applyStyles) rather than built
	// conditionally, so the setting applies without a rerender.
	row.classList.toggle("is-owner", context.isOwnerMessage(msg));

	const { badge, tail } = createAuthorBadge(author_text);

	// a sibling of the bubble, so it can straddle the bubble's bottom edge without being clipped
	const reactionBar = createReactionBar((emoji) => onReaction(msg.header.id, "remove", emoji));

	// after the bubble in DOM order, so the tail paints over the bubble's border ring
	row.append(wrapper, reactionBar, replyBtn, badge);
	updateReactionBar(row, readReactions(msg.header));

	registerSticky(row, badge, ctx, () => tailInsets(row, wrapper, badge, tail), resyncReplyTarget);

	return {
		wrapper,
		content,
		row
	}
}

// tail size in the SVG's own user units. Drawn once apex-up-and-left and mirrored in CSS
// for owner messages, so one shape serves both sides.
const TAIL_SIZE = 12;

// how far the tail is pushed into the bubble to hide its border ring at the join.
// Must match --msg-tail-overlap in styles.css, which does the pushing.
const TAIL_OVERLAP = 2;

function createTailSvg(): SVGSVGElement {
	const NS = "http://www.w3.org/2000/svg";

	const svg = document.createElementNS(NS, "svg");
	svg.setAttribute("viewBox", `0 0 ${TAIL_SIZE} ${TAIL_SIZE}`);
	svg.setAttribute("width", `${TAIL_SIZE}`);
	svg.setAttribute("height", `${TAIL_SIZE}`);

	/* Two paths over one triangle. The closed one fills it in the bubble's colour right
	   across the overlap, covering the bubble's border ring at the join. The open one
	   strokes only the two outer edges and stops short by the overlap - the third edge is
	   the seam and must stay unstroked, and a full-width outline would leave two stubs of
	   border poking into the bubble's interior. */
	const edge = TAIL_SIZE - TAIL_OVERLAP;

	const fill = document.createElementNS(NS, "path");
	fill.setAttribute("d", `M ${TAIL_SIZE} 0 L 0 0 L ${TAIL_SIZE} ${TAIL_SIZE} Z`);
	fill.setAttribute("class", "msg-author-badge-tail-fill");

	const stroke = document.createElementNS(NS, "path");
	stroke.setAttribute("d", `M ${edge} 0 L 0 0 L ${edge} ${edge}`);
	stroke.setAttribute("class", "msg-author-badge-tail-stroke");

	svg.append(fill, stroke);
	return svg;
}

function createAuthorBadge(authorText: string): { badge: HTMLDivElement; tail: HTMLSpanElement } {

	const badge = createDiv();
	badge.className = "msg-author-badge";

	// purely decorative - the name is already a copyable button in the header, and anything
	// hit-testable here would dead-zone the reply button on owner messages
	badge.setAttribute("aria-hidden", "true");

	const avatar = createSpan();
	avatar.className = "msg-author-badge-avatar";
	setIcon(avatar, "user");

	const name = createSpan();
	name.className = "msg-author-badge-name";
	name.textContent = authorText;

	const tail = createSpan();
	tail.className = "msg-author-badge-tail";
	tail.append(createTailSvg());

	badge.append(avatar, name, tail);

	return { badge, tail };
}

// keeps the tail clear of the bubble's rounded corners, where it would otherwise hang off
// the curve with a gap behind it. Given as room to leave at each end of the row, measured
// back from where the tail sits within the badge. The reaction bar extends the row below
// the bubble, so that space is left out as well.
function tailInsets(row: HTMLElement, bubble: HTMLElement, badge: HTMLElement, tail: HTMLElement): StickyInsets {
	const radius = parseFloat(
		getComputedStyle(row).getPropertyValue("--settings-msg-corner-radius")
	) || 0;

	const tailTop = tail.offsetTop;
	const tailBottom = tailTop + tail.offsetHeight;
	const belowBubble = Math.max(0, row.offsetHeight - (bubble.offsetTop + bubble.offsetHeight));

	return {
		top: Math.max(DEFAULT_TOP_INSET, radius - tailTop),
		bottom: belowBubble + Math.max(0, radius + tailBottom - badge.offsetHeight)
	};
}

/* One click handler for the whole bar, reading the emoji off the pill, so the bar can be
   refilled from anywhere (see updateReactionBar) without re-binding listeners. */
function createReactionBar(onRemove: (emoji: string) => void): HTMLDivElement {
	const bar = createDiv();
	bar.className = "msg-reaction-bar";

	bar.addEventListener("click", (e) => {
		const pill = (e.target as HTMLElement | null)?.closest<HTMLElement>(".msg-reaction");
		const emoji = pill?.dataset.emoji;
		if (!emoji) return;

		e.stopPropagation();
		onRemove(emoji);
	});

	return bar;
}

/* Fills a row's reaction bar and sets its data-has-reactions flag, which styles.css uses to
   show the bar and make room for it. */
export function updateReactionBar(row: HTMLElement, reactions: Reaction[]) {
	row.dataset.hasReactions = String(reactions.length > 0);

	const bar = row.querySelector<HTMLElement>(":scope > .msg-reaction-bar");
	if (!bar) return;

	bar.empty();
	for (const { emoji, count } of reactions) {
		const pill = bar.createEl("button", { cls: "msg-reaction" });
		pill.type = "button";
		pill.dataset.emoji = emoji;
		pill.setAttribute("aria-label", `Remove ${emoji} reaction`);

		pill.createSpan({ cls: "msg-reaction-emoji", text: emoji });
		if (count > 1) pill.createSpan({ cls: "msg-reaction-count", text: String(count) });
	}
}

/* Manual `position: sticky` for the reply icon - see sticky.ts for why CSS sticky isn't
   usable here, and for the shared placement maths. This one keeps its own listeners rather
   than joining the shared registry: the button is only visible while its row is hovered, so
   exactly one row at a time is ever tracked. */
function attachStickyReplyIcon(row: HTMLElement, btn: HTMLElement, icon: HTMLElement, ctx: MarkdownPostProcessorContext) {

	let scroller: Element | null = null;
	// kept rather than read back from the scroller at teardown - see ScrollerGroup in sticky.ts
	let scrollerWin: Window | null = null;
	let rafId: number | null = null;

	const update = () => {
		rafId = null;
		if (!scroller) return;

		const offset = computeStickyOffset(
			scroller.getBoundingClientRect(),
			row.getBoundingClientRect(),
			icon.offsetHeight
		);

		icon.setCssStyles({ transform: `translateY(${offset}px)` });
	};

	const scheduleUpdate = () => {
		if (rafId !== null || !scrollerWin) return;
		rafId = scrollerWin.requestAnimationFrame(update);
	};

	const start = () => {
		scroller = row.closest(".cm-scroller, .markdown-preview-view");
		if (!scroller) return;

		scroller.addEventListener("scroll", scheduleUpdate, { passive: true });

		// the scroller's own window - see the same call in sticky.ts
		scrollerWin = scroller.win;
		scrollerWin.addEventListener("resize", scheduleUpdate, { passive: true });

		update();
	};

	const stop = () => {
		if (rafId !== null) {
			scrollerWin?.cancelAnimationFrame(rafId);
			rafId = null;
		}
		scroller?.removeEventListener("scroll", scheduleUpdate);
		scrollerWin?.removeEventListener("resize", scheduleUpdate);
		scroller = null;
		scrollerWin = null;
		icon.setCssStyles({ transform: "" });
	};

	row.addEventListener("mouseenter", start);
	row.addEventListener("mouseleave", stop);

	// safety net: tears the listeners down if the row is destroyed mid-hover (e.g. a full
	// note re-render) without a mouseleave ever firing
	const child = new MarkdownRenderChild(btn);
	child.onunload = stop;
	ctx.addChild(child);
}

/* An undefined target means the message replied to isn't in the file - deleted, or a reply_to
   that never resolved. That renders as an inert banner rather than no banner: the reply_to is
   still in the file, so dropping it silently loses the relationship. */
function createReplyBanner(targetEntry: MessageEntry | undefined, onScroll: () => void): HTMLDivElement {

	const banner = createDiv();
	banner.className = "msg-reply-banner";

	const icon = createSpan();
	icon.className = "msg-reply-banner-icon";
	setIcon(icon, "corner-up-left");

	const text = createSpan();
	text.className = "msg-reply-banner-text";

	banner.append(icon, text);

	if (!targetEntry) {
		banner.classList.add("is-missing");
		text.textContent = "Message not found";

		// no role, tabIndex or listeners: there is nothing to scroll to, so it must not read
		// as a button to a pointer, to the keyboard, or to a screen reader
		return banner;
	}

	const author = targetEntry.message.header.author || "Unknown";
	const preview = targetEntry.message.content.trim().replace(/\s+/g, " ").slice(0, 80);
	text.textContent = preview ? `${author}: ${preview}` : author;

	banner.setAttribute("role", "button");
	banner.tabIndex = 0;

	const scroll = (e: Event) => {
		e.stopPropagation();
		onScroll();
	};
	banner.addEventListener("click", scroll);
	banner.addEventListener("keydown", (e) => {
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			onScroll();
		}
	});

	return banner;
}

function createMessageActionsMenu({
	plugin,
	ctx,
	msg,
	wrapper,
	content,
	onToggle,
	onPin,
	onReactionPicker
} : CreateMenuParams) {

	const filePath = ctx.sourcePath;
	const app = plugin.app;

	const menu = createDiv();
	menu.className = "msg-action-menu";

	const buttonContainer = createDiv();
	buttonContainer.className = "msg-action-btn-container";
	buttonContainer.addEventListener("click", (e) => {
		e.stopPropagation();
	});

	// icon-only, so each carries its own label - it is both the accessible name and the
	// tooltip Obsidian renders from [aria-label]
	const editBtn = createEl("button");
	editBtn.className = "msg-action-btn msg-edit-btn";
	editBtn.setAttribute("aria-label", "Edit message");
	setIcon(editBtn, "pencil");

	const deleteBtn = createEl("button");
	deleteBtn.className = "msg-action-btn msg-delete-btn";
	deleteBtn.setAttribute("aria-label", "Delete message");
	setIcon(deleteBtn, "trash");

	const copyBtn = createEl("button");
	copyBtn.className = "msg-action-btn msg-copy-btn";
	copyBtn.setAttribute("aria-label", "Copy message");
	setIcon(copyBtn, "copy");

	const menuBtn = createEl("button");
	menuBtn.className = "msg-action-btn msg-menu-btn";
	menuBtn.setAttribute("aria-label", "Message actions");
	setIcon(menuBtn, "menu");
	menuBtn.addEventListener("click", (e) => {
		e.stopPropagation();
		onToggle(menu);
	});

	const favBtn = createEl("button");
	favBtn.className = "msg-action-btn msg-fav-btn";
	favBtn.setAttribute("aria-label", "Pin message");
	setIcon(favBtn, "pin");
	favBtn.addEventListener("click", (e) => {
		e.stopPropagation();
		onPin(msg.header.id);
	});

	const reactBtn = createEl("button");
	reactBtn.className = "msg-action-btn msg-react-btn";
	reactBtn.setAttribute("aria-label", "Add reaction");
	setIcon(reactBtn, "smile-plus");
	reactBtn.addEventListener("click", (e) => {
		e.stopPropagation();
		onReactionPicker(msg.header.id, reactBtn);
	});

	buttonContainer.append(editBtn, deleteBtn, copyBtn, reactBtn, favBtn, menuBtn);
	menu.append(buttonContainer, menuBtn);

	/* ---------------- COPY ---------------- */

	/* Outside the handler, so a second copy cancels the first one's pending icon reset. Not
	   routed through the plugin's `later`: this one only sets an icon on its own button. */
	let resetTimer: number | undefined;

	copyBtn.addEventListener("click", () => {
		void (async () => {
			if (!await copyText(msg.content, "Copied message")) return;

			copyBtn.classList.add("fade");
			window.setTimeout(() => {
				setIcon(copyBtn, "checkmark");
				copyBtn.classList.remove("fade");
			}, 150);

			window.clearTimeout(resetTimer);

			resetTimer = window.setTimeout(() => {
				copyBtn.classList.add("fade");
				window.setTimeout(() => {
					setIcon(copyBtn, "copy");
					copyBtn.classList.remove("fade");
				}, 180);
			}, 1100);
		})();
	});

	/* ---------------- DELETE ---------------- */
	deleteBtn.addEventListener("click", (e) => {

		void (async () => {

			e.stopPropagation();

			new ConfirmDeleteModal(app, () => {

				void (async () => {
					const file = app.vault.getAbstractFileByPath(filePath);
					if (!(file instanceof TFile)) return;

					// returning null removes the block. The message is located by id in the
					// file's live text, so this can't delete a neighbour after the lines
					// shifted - and it targets THIS message's file, not the focused one
					const removed = await plugin.withMessageBlock(
						file,
						msg.header.id,
						() => null
					);

					if (removed) {
						// a reply pending on the message that just went away would be written
						// into the next sent message as a reply_to pointing at nothing
						if (plugin.getChatNote(file).replyTo === msg.header.id) {
							await plugin.handleCancelReply(file);
						}

						new Notice("Deleted message");
					}

				})();
			}).open();
		})();
	});

	/* ---------------- EDIT ---------------- */
	editBtn.addEventListener("click", (e) => {

		void (async () => {
			e.stopPropagation();

			if (plugin.activeEditor?.container === content.firstChild) {
				return;
			}

			const file = app.vault.getAbstractFileByPath(filePath);
			if (!(file instanceof TFile)) return;

			/* No file read to open the editor: the rendered message already carries its
			   own body. The file is only touched on save, and the block is re-located by
			   id then - so an edit made while the note shifted underneath still lands on
			   the right message. */
			const textarea = createEl("textarea");
			textarea.className = "msg-inline-editor";
			textarea.value = msg.content;

			textarea.setCssStyles({ height: "auto" });
			textarea.setCssStyles({ height: `${textarea.scrollHeight}px` });

			const saveBtn = createEl("button");
			saveBtn.textContent = "Save";
			saveBtn.className = "msg-btn msg-editor-save-btn";

			const cancelBtn = createEl("button");
			cancelBtn.textContent = "Cancel";
			cancelBtn.className = "msg-btn msg-editor-cancel-btn";

			const btnRow = createDiv();
			btnRow.className = "msg-editor-buttons";
			btnRow.append(saveBtn, cancelBtn);

			const editorWrapper = createDiv();
			editorWrapper.className = "msg-editor-wrapper";
			editorWrapper.append(textarea, btnRow);

			const restore = () => {
				content.empty();
				content.appendChild(originalContent);
				plugin.clearActiveEditor({ container: editorWrapper });
			};

			// closes whichever editor was open before this one
			plugin.handleOpenEditor({
				container: editorWrapper,
				restore
			});

			const originalContent = content.cloneNode(true);
			content.empty();
			content.appendChild(editorWrapper);
			textarea.focus();

			const autoResize = () => {
				textarea.setCssStyles({ height: "auto" });
				textarea.setCssStyles({ height: `${textarea.scrollHeight}px` });
			};
			textarea.addEventListener("input", autoResize);
			autoResize();

			cancelBtn.addEventListener("click", () => {
				restore();
			});

			saveBtn.addEventListener("click", () => {

				void (async () => {
					// same fence guard the chat input applies on send - an edit writes to
					// the file through the same block and breaks it the same way
					const newContent = clampBackticks(textarea.value);

					/* The header is taken from the file's own copy of the block, not from
					   the message this menu was built for - so a header edited elsewhere
					   in the meantime survives the save instead of being written back
					   stale. The trailing "" from toString()'s final newline is dropped,
					   or every save would grow a blank line. */
					await plugin.withMessageBlock(file, msg.header.id, ({ message }) =>
						message
							.setContent(newContent)
							.toString()
							.replace(/\n$/, "")
							.split("\n")
					);

					// re-rendered here rather than left to the write's own re-render, so the
					// bubble updates the moment Save is pressed
					content.empty();

					// bound to this block, not to the plugin - see the processor in main.ts
					const renderChild = new MarkdownRenderChild(content);
					ctx.addChild(renderChild);

					await MarkdownRenderer.render(
						app,
						newContent,
						content,
						filePath,
						renderChild
					);
					plugin.linkPreviews.decorate(content, newContent, renderChild);

					plugin.clearActiveEditor({ container: editorWrapper });
				})();

			});
		})();
	});

	return {
		menu,
		wrapper,
		content
	};
}

/* The previews for the links in a message just sent. Its row is already on screen, so the
   cards are painted in as they arrive; the chat then follows the grown last message the way
   the send itself did. */
async function fetchSentPreviews(plugin: ChatNotesPlugin, file: TFile, value: string) {
	if (!plugin.settings.showLinkPreviews) return;
	const urls = findPreviewUrls(value);
	if (urls.length === 0) return;

	try {
		const added = await plugin.linkPreviews.fetch(urls);
		if (added > 0 && plugin.getConfigCache(file).scrollOnSend) plugin.scrollToBottomAfterSend(file);
	} catch (error) {
		console.error("Chat Notes: fetching link previews failed", error);
	}
}

function createMessageHeader(authorText: string, timestampText: string, menu: HTMLDivElement): HTMLDivElement {

	const header = createDiv();
	header.className = "msg-header";

	const meta = createDiv();
	meta.className = "msg-header-meta";

	const author = createEl("button");
	author.type = "button";
	author.className = "msg-author";
	author.textContent = authorText;
	author.setAttribute("aria-label", "Copy author");
	author.addEventListener("click", (e) => {
		e.stopPropagation();
		void copyText(authorText, "Copied author");
	});

	const timestamp = createEl("button");
	timestamp.type = "button";
	timestamp.className = "msg-timestamp";
	timestamp.textContent = timestampText;
	timestamp.setAttribute("aria-label", "Copy date");
	timestamp.addEventListener("click", (e) => {
		e.stopPropagation();
		void copyText(timestampText, "Copied date");
	});

	meta.append(author, timestamp);
	header.append(meta, menu);

	return header;
}
