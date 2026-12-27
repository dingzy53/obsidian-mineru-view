import type { NormalizedBox } from "../mineru/domain";
import { formatBoxTypeLabel, sortByReadingOrder } from "./boxes";

export const LAYER_CLASS = "mineru-page-layer";
const BOX_INDEX_ATTR = "data-mineru-box-index";

/** Page appearance and arrow geometry. */
export interface LayerOptions {
	mode: "all" | "hover";
	showBadges: boolean;
	showArrows: boolean;
	fillOpacity: number;
	/** Height over width of the page, for the arrow drawing. */
	aspect: number;
}

/** Percentage with at most four decimals, e.g. `12.3457%`. */
function percent(value: number): string {
	return `${Number((value * 100).toFixed(4))}%`;
}

export function applyLayerStyle(layer: HTMLElement, options: Pick<LayerOptions, "mode" | "showBadges" | "fillOpacity">): void {
	layer.toggleClass("mineru-mode-all", options.mode === "all");
	layer.toggleClass("mineru-mode-hover", options.mode === "hover");
	layer.toggleClass("mineru-hide-badges", !options.showBadges);
	layer.setCssProps({ "--mineru-fill-alpha": String(options.fillOpacity) });
}

export interface PageLayer {
	layer: HTMLElement;
	boxes: NormalizedBox[];
	elements: Map<number, HTMLElement>;
}

/**
 * Builds the overlay of one page and appends it to the page element. Boxes are
 * positioned in percentages of the page, so the layer follows zoom without
 * being rebuilt. Only the reading-order badges take the pointer: the PDF
 * keeps text selection, links and clicks everywhere else, and the controller
 * finds the box under the pointer by its position.
 */
export function buildPageLayer(pageEl: HTMLElement, boxes: NormalizedBox[], options: LayerOptions): PageLayer {
	const layer = pageEl.doc.createElement("div");
	const elements = new Map<number, HTMLElement>();
	layer.classList.add(LAYER_CLASS);
	applyLayerStyle(layer, options);

	const ordered = sortByReadingOrder(boxes);
	const badges = new Map<number, HTMLButtonElement>();
	if (options.showArrows) drawArrows(layer, ordered, options.aspect);

	// Largest first, so a small box inside a large one stays reachable.
	const byArea = [...boxes].sort((a, b) => b.bbox.width * b.bbox.height - a.bbox.width * a.bbox.height);
	for (const box of byArea) {
		const boxEl = layer.createDiv({
			cls: "mineru-box",
			attr: { "data-mineru-box-type": box.type, [BOX_INDEX_ATTR]: String(box.rawIndex) },
		});
		elements.set(box.rawIndex, boxEl);
		boxEl.setCssProps({
			"--mineru-x": percent(box.bbox.x),
			"--mineru-y": percent(box.bbox.y),
			"--mineru-w": percent(box.bbox.width),
			"--mineru-h": percent(box.bbox.height),
		});
		const label = formatBoxTypeLabel(box.type);
		const button = boxEl.createEl("button", {
			cls: "mineru-box-index",
			text: String(box.pageIndexLabel),
			attr: {
				type: "button",
				"aria-label": `${label} ${box.pageIndexLabel} on page ${box.page}. Use arrow keys to move between blocks.`,
				"aria-haspopup": "menu",
				tabindex: box === ordered[0] ? "0" : "-1",
			},
		});
		if (box.bbox.x + box.bbox.width > 0.95) button.addClass("mineru-inset-badge");
		badges.set(box.rawIndex, button);
		boxEl.createSpan({ cls: "mineru-box-label", text: label, attr: { "aria-hidden": "true" } });
	}
	navigateBadges(layer, ordered.map((box) => badges.get(box.rawIndex)!));
	pageEl.appendChild(layer);
	return { layer, boxes, elements };
}

/** Keep one tab stop per rendered page, independent of visual stacking order. */
function navigateBadges(layer: HTMLElement, buttons: HTMLButtonElement[]): void {
	let current = 0;
	layer.addEventListener("focusin", (event) => {
		const index = buttons.indexOf(event.target as HTMLButtonElement);
		if (index < 0 || index === current) return;
		buttons[current].tabIndex = -1;
		buttons[index].tabIndex = 0;
		current = index;
	});
	layer.addEventListener("keydown", (event) => {
		if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
		let next: number;
		switch (event.key) {
			case "ArrowDown":
			case "ArrowRight": next = current + 1; break;
			case "ArrowUp":
			case "ArrowLeft": next = current - 1; break;
			case "Home": next = 0; break;
			case "End": next = buttons.length - 1; break;
			default: return;
		}
		event.preventDefault();
		event.stopPropagation();
		buttons[next]?.focus();
	});
}

/** The box a pointer event landed on (its badge), by its position in the result. */
export function getBoxIndexFromEvent(event: { target: EventTarget | null }): number | null {
	const target = event.target;
	if (!target || !(target as Node).instanceOf(Element)) return null;
	const boxEl = (target as Element).closest(`[${BOX_INDEX_ATTR}]`);
	const value = Number.parseInt(boxEl?.getAttribute(BOX_INDEX_ATTR) ?? "", 10);
	return Number.isInteger(value) ? value : null;
}

/** Width of the arrow drawing's coordinate system; its height is `ARROW_UNITS * aspect`. */
const ARROW_UNITS = 1000;
const ARROW_HEAD = 9;

/** One polyline through the box centres in reading order, with a head at each stop. */
function drawArrows(layer: HTMLElement, ordered: NormalizedBox[], aspect: number): void {
	if (ordered.length < 2) return;
	const height = ARROW_UNITS * aspect;
	const points = ordered.map((box) => ({
		x: (box.bbox.x + box.bbox.width / 2) * ARROW_UNITS,
		y: (box.bbox.y + box.bbox.height / 2) * height,
	}));

	const lines: string[] = [];
	const heads: string[] = [];
	for (let i = 1; i < points.length; i++) {
		const from = points[i - 1];
		const to = points[i];
		const length = Math.hypot(to.x - from.x, to.y - from.y);
		if (length < 1) continue;
		lines.push(`M${fmt(from.x)} ${fmt(from.y)}L${fmt(to.x)} ${fmt(to.y)}`);
		// Unit vector along the segment and its normal.
		const ux = (to.x - from.x) / length;
		const uy = (to.y - from.y) / length;
		const bx = to.x - ux * ARROW_HEAD;
		const by = to.y - uy * ARROW_HEAD;
		const half = ARROW_HEAD * 0.45;
		heads.push(
			`M${fmt(to.x)} ${fmt(to.y)}L${fmt(bx - uy * half)} ${fmt(by + ux * half)}L${fmt(bx + uy * half)} ${fmt(by - ux * half)}Z`,
		);
	}

	const svg = layer.createSvg("svg", {
		cls: "mineru-arrows",
		attr: { viewBox: `0 0 ${ARROW_UNITS} ${fmt(height)}`, preserveAspectRatio: "none", "aria-hidden": "true" },
	});
	svg.createSvg("path", { cls: "mineru-arrow-lines", attr: { d: lines.join("") } });
	svg.createSvg("path", { cls: "mineru-arrow-heads", attr: { d: heads.join("") } });
	const start = points[0];
	svg.createSvg("circle", { cls: "mineru-arrow-start", attr: { cx: fmt(start.x), cy: fmt(start.y), r: "4" } });
}

function fmt(value: number): string {
	return String(Number(value.toFixed(1)));
}
