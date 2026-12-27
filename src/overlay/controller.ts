import type { App, FileView, TFile } from "obsidian";
import { openBoxMenu } from "../copy/boxMenu";
import type { NormalizedBox, OverlayMode } from "../mineru/domain";
import type { PageGeometry } from "../pdf/pageGeometry";
import { findLivePages, findPageOf, getPageAspect, getPageNumber, hasViewerMenu } from "../pdf/viewerAdapter";
import type { MinerUResult, ResultStore } from "../results/store";
import { nextMode, type MinerUSettings } from "../settingsModel";
import { findBoxAt } from "./boxes";
import { LAYER_CLASS, applyLayerStyle, buildPageLayer, getBoxIndexFromEvent, type LayerOptions, type PageLayer } from "./render";
import { removeToolbarButton, syncToolbarButton } from "./toolbar";

/** Where the pointer is: enough of a mouse event to find the box under it. */
interface PointerAt {
	target: EventTarget | null;
	clientX: number;
	clientY: number;
}

const HOVERED_CLASS = "mineru-is-hovered";

/** What a controller needs from the plugin. */
export interface OverlayHost {
	readonly app: App;
	readonly settings: MinerUSettings;
	readonly store: ResultStore;
	readonly geometry: PageGeometry;
	openLegend(controller: OverlayController): void;
}

/**
 * The overlay of one PDF view: loads the PDF's MinerU result, draws a layer on
 * each live page, and keeps the layers there.
 *
 * pdf.js removes children it does not own from a page whenever it resets the
 * page (zoom, rotation, scrolling it out of view and back), so a
 * `MutationObserver` on the view, batched per animation frame, puts missing
 * layers back. {@link sync} is idempotent: it only adds what is missing, so
 * the mutations it causes itself end after one more pass.
 *
 * Boxes do not take the pointer, so the PDF keeps text selection and links.
 * The box under the pointer is found by position: it is highlighted while
 * hovered, and its menu opens on right-click (unless text is selected, so the
 * viewer's own menu stays available) or on a click on its badge.
 */
export class OverlayController {
	/** Per-view mode; starts from the default in settings. */
	mode: OverlayMode;
	result: MinerUResult | null = null;
	resultMessage = "No MinerU result found for this PDF.";

	private file: TFile | null;
	// Obsidian mutates the same TFile on rename.
	private loadedPath: string | undefined;
	private observer: MutationObserver | null = null;
	private frame: { win: Window; id: number } | null = null;
	private stopMigrationWatch: (() => void) | null = null;
	private loadToken = 0;
	private destroyed = false;
	/** The visible boxes of each page layer, for hit-testing. */
	private readonly layers = new WeakMap<HTMLElement, PageLayer>();
	private waitingForSize = false;
	private resize: ResizeObserver | null = null;
	private readonly pointerListeners = new AbortController();
	private pointer: PointerAt | null = null;
	private pointerFrame: { win: Window; id: number } | null = null;
	private hovered: HTMLElement | null = null;

	constructor(
		private readonly host: OverlayHost,
		private readonly view: FileView,
	) {
		this.mode = host.settings.defaultMode;
		this.file = view.file;
		this.loadedPath = view.file?.path;
	}

	get container(): HTMLElement {
		return this.view.containerEl;
	}

	get filePath(): string | null {
		return this.file?.path ?? null;
	}

	/** The result folder this view's PDF maps to. */
	get resultFolder(): string | null {
		return this.file ? this.host.store.folderFor(this.file) : null;
	}

	start(): void {
		this.observe();
		this.listen();
		// Moving the tab to another window re-parents the view; the observer
		// and animation frames belong to the old window.
		this.stopMigrationWatch = this.container.onWindowMigrated(() => {
			this.cancelFrames();
			this.observe();
			this.refresh();
		});
		void this.reload();
	}

	/** Called when the view shows another file. */
	setFile(file: TFile | null): void {
		if (file === this.file && file?.path === this.loadedPath) {
			if (this.waitingForSize) this.scheduleSync();
			return;
		}
		this.file = file;
		this.loadedPath = file?.path;
		this.result = null;
		this.resultMessage = "Loading the MinerU result…";
		this.refresh();
		void this.reload();
	}

	/** Reads the result again (from the store's cache unless it was invalidated). */
	async reload(): Promise<void> {
		if (this.destroyed) return;
		const token = ++this.loadToken;
		const lookup = this.file ? await this.host.store.get(this.file) : null;
		if (this.destroyed || token !== this.loadToken) return;
		this.result = lookup?.result ?? null;
		this.resultMessage = lookup && !lookup.result ? lookup.message : "No MinerU result found for this PDF.";
		this.refresh();
	}

	setMode(mode: OverlayMode): void {
		if (mode === this.mode) return;
		this.mode = mode;
		this.refresh(false);
	}

	cycleMode(): void {
		this.setMode(nextMode(this.mode));
	}

	/** Only new results, filtering and arrow changes require new box elements. */
	refresh(rebuild = true): void {
		if (this.destroyed) return;
		// This full pass supersedes any scan already queued by the observer.
		if (this.frame) this.frame.win.cancelAnimationFrame(this.frame.id);
		this.frame = null;
		const mode = this.mode;
		if (rebuild) {
			this.removeLayers();
		} else if (mode !== "off") {
			const { showIndexBadges, fillOpacity } = this.host.settings;
			this.container.querySelectorAll<HTMLElement>(`.${LAYER_CLASS}`).forEach((layer) =>
				applyLayerStyle(layer, { mode, showBadges: showIndexBadges, fillOpacity }),
			);
		}
		this.sync();
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.result = null;
		this.observer?.disconnect();
		this.observer = null;
		this.resize?.disconnect();
		this.resize = null;
		this.stopMigrationWatch?.();
		this.stopMigrationWatch = null;
		this.cancelFrames();
		this.pointerListeners.abort();
		this.removeLayers();
		removeToolbarButton(this.container);
	}

	private cancelFrames(): void {
		if (this.frame) this.frame.win.cancelAnimationFrame(this.frame.id);
		this.frame = null;
		if (this.pointerFrame) this.pointerFrame.win.cancelAnimationFrame(this.pointerFrame.id);
		this.pointerFrame = null;
		this.pointer = null;
	}

	private observe(): void {
		this.observer?.disconnect();
		const win = this.container.win as Window & typeof globalThis;
		this.resize?.disconnect();
		this.resize = new win.ResizeObserver(() => {
			if (this.waitingForSize) this.scheduleSync();
		});
		this.resize.observe(this.container);
		// The constructor of the element's own window, so it also works in popouts.
		this.observer = new win.MutationObserver(() => this.scheduleSync());
		this.observer.observe(this.container, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["data-loaded"],
		});
	}

	/**
	 * Pointer listeners on the view's container, which stays the same element
	 * when the view moves to another window. Removed in {@link destroy}.
	 */
	private listen(): void {
		const signal = this.pointerListeners.signal;
		this.container.addEventListener("pointermove", (event) => this.onPointerMove(event), { signal });
		this.container.addEventListener("pointerleave", () => {
			this.pointer = null;
			this.setHovered(null);
		}, { signal });
		// Capture, so the menu of a box replaces the viewer's own on that click.
		this.container.addEventListener("contextmenu", (event) => this.onContextMenu(event), { signal, capture: true });
	}

	private scheduleSync(): void {
		if (this.frame || this.destroyed) return;
		const win = this.container.win;
		const id = win.requestAnimationFrame(() => {
			this.frame = null;
			this.sync();
		});
		this.frame = { win, id };
	}

	/** Adds the toolbar button and any missing layer. Changes nothing when all is in place. */
	private sync(): void {
		if (this.destroyed) return;
		syncToolbarButton(
			this.container,
			{ mode: this.mode, hasResult: this.result !== null },
			{ onCycle: () => this.onToolbarClick(), onLegend: () => this.host.openLegend(this) },
		);

		this.waitingForSize = false;
		if (!this.hovered?.isConnected) this.hovered = null;
		const result = this.result;
		const mode = this.mode;
		if (!result || mode === "off") {
			this.removeLayers();
			this.observer?.takeRecords();
			return;
		}

		const settings = this.host.settings;
		const options: Omit<LayerOptions, "aspect"> = {
			mode,
			showBadges: settings.showIndexBadges,
			showArrows: settings.showArrows,
			fillOpacity: settings.fillOpacity,
		};
		const hidden = new Set(settings.hiddenTypes);
		const mounts: { pageEl: HTMLElement; boxes: NormalizedBox[]; aspect: number }[] = [];
		// Finish all geometry reads before appending any layers. Hidden tabs
		// are retried when the view becomes visible or its layout changes.
		for (const pageEl of findLivePages(this.container)) {
			if (pageEl.querySelector(`:scope > .${LAYER_CLASS}`)) continue;
			const pageNumber = getPageNumber(pageEl);
			const boxes = pageNumber === null ? undefined : result.pages.get(pageNumber);
			if (!boxes || boxes.length === 0) continue;
			const visible = boxes.filter((box) => !hidden.has(box.type));
			if (!visible.length) continue;
			const aspect = options.showArrows && visible.length > 1 ? getPageAspect(pageEl) : 1;
			if (aspect === null) {
				this.waitingForSize = true;
				continue;
			}
			mounts.push({ pageEl, boxes: visible, aspect });
		}
		for (const { pageEl, boxes, aspect } of mounts) {
			const page = buildPageLayer(pageEl, boxes, { ...options, aspect });
			this.layers.set(page.layer, page);
			page.layer.addEventListener("click", (event) => this.onBadgeClick(event));
		}
		// This synchronous pass has reconciled the entire view. Do not
		// schedule a second frame just to rediscover our own layer writes.
		this.observer?.takeRecords();
	}

	private removeLayers(): void {
		this.setHovered(null);
		this.container.querySelectorAll(`.${LAYER_CLASS}`).forEach((layer) => layer.remove());
	}

	/** The box at a point of the view, with the layer it is drawn on. */
	private boxAt(at: PointerAt): { box: NormalizedBox; layer: HTMLElement } | null {
		if (!this.result || this.mode === "off") return null;
		const target = at.target;
		if (!target || !(target as Node).instanceOf(Element)) return null;
		const pageEl = findPageOf(target as Element);
		const layer = pageEl?.querySelector<HTMLElement>(`:scope > .${LAYER_CLASS}`);
		const boxes = layer ? this.layers.get(layer)?.boxes : undefined;
		if (!layer || !boxes) return null;

		// On a badge, which sits outside its box: that box.
		const badgeIndex = getBoxIndexFromEvent(at);
		if (badgeIndex !== null) {
			const box = boxes.find((candidate) => candidate.rawIndex === badgeIndex);
			return box ? { box, layer } : null;
		}
		const rect = layer.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return null;
		const box = findBoxAt(boxes, (at.clientX - rect.left) / rect.width, (at.clientY - rect.top) / rect.height);
		return box ? { box, layer } : null;
	}

	/** Hover highlight, at most once per frame. */
	private onPointerMove(event: PointerEvent): void {
		if (this.destroyed || !this.result || this.mode === "off") return;
		this.pointer = { target: event.target, clientX: event.clientX, clientY: event.clientY };
		if (this.pointerFrame) return;
		const win = this.container.win;
		const id = win.requestAnimationFrame(() => {
			this.pointerFrame = null;
			const at = this.pointer;
			this.pointer = null;
			const hit = at ? this.boxAt(at) : null;
			this.setHovered(hit ? this.layers.get(hit.layer)?.elements.get(hit.box.rawIndex) ?? null : null);
		});
		this.pointerFrame = { win, id };
	}

	private setHovered(boxEl: HTMLElement | null): void {
		if (boxEl === this.hovered) return;
		this.hovered?.removeClass(HOVERED_CLASS);
		boxEl?.addClass(HOVERED_CLASS);
		this.hovered = boxEl;
	}

	private onContextMenu(event: MouseEvent): void {
		if (getBoxIndexFromEvent(event) === null && hasViewerMenu(event.target)) return;
		// Text selected in this view: leave the right-click to the viewer.
		const selection = this.container.win.getSelection();
		if (
			selection &&
			!selection.isCollapsed &&
			selection.toString().trim() !== "" &&
			this.container.contains(selection.anchorNode)
		)
			return;
		const hit = this.boxAt(event);
		if (hit) this.openMenu(event, hit.box);
	}

	private onBadgeClick(event: MouseEvent): void {
		const hit = this.boxAt(event);
		if (hit) this.openMenu(event, hit.box);
	}

	private onToolbarClick(): void {
		if (!this.result) {
			this.host.openLegend(this);
			return;
		}
		this.cycleMode();
	}

	private openMenu(event: MouseEvent, box: NormalizedBox): void {
		const file = this.file;
		const result = this.result;
		if (!file || !result) return;
		event.preventDefault();
		event.stopPropagation();
		const { app, store, geometry } = this.host;
		openBoxMenu({ app, store, geometry, file, result, win: this.container.win }, box, event);
	}
}
