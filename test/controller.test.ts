// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { FileView } from "obsidian";
import { OverlayController, type OverlayHost } from "../src/overlay/controller";
import { DEFAULT_SETTINGS } from "../src/settingsModel";

vi.mock("obsidian", () => ({ setIcon: vi.fn(), setTooltip: vi.fn() }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock("../src/copy/boxMenu", () => ({ openBoxMenu: openMenu }));

function frames() {
	let next = 1;
	const pending = new Map<number, FrameRequestCallback>();
	return {
		MutationObserver,
		ResizeObserver: class {
			observe() {}
			disconnect() {}
		},
		getSelection: () => document.getSelection(),
		requestAnimationFrame(callback: FrameRequestCallback) {
			const id = next++;
			pending.set(id, callback);
			return id;
		},
		cancelAnimationFrame(id: number) { pending.delete(id); },
		pending,
		flush() {
			const frames = [...pending.values()];
			pending.clear();
			frames.forEach((callback) => callback(0));
		},
	};
}

function setup() {
	const container = document.body.appendChild(document.createElement("div"));
	let move: () => void;
	let win = frames();
	const unsubscribe = vi.fn();
	Object.defineProperties(container, {
		win: { get: () => win },
		onWindowMigrated: { value: (callback: () => void) => { move = callback; return unsubscribe; } },
	});
	const settings = { ...DEFAULT_SETTINGS };
	const view = { containerEl: container, file: { path: "paper.pdf" } } as unknown as FileView;
	const result = { pages: new Map() };
	const store = { get: vi.fn(async () => ({ result })) };
	const controller = new OverlayController({ store, settings } as unknown as OverlayHost, view);
	controller.start();
	return {
		controller, container, settings, result, store, unsubscribe, win, view,
		migrate() {
			win = frames();
			move();
			return win;
		},
	};
}

afterEach(() => { document.body.replaceChildren(); vi.clearAllMocks(); });

it("cancels both frames in the old window and resumes in the destination", async () => {
	const { controller, container, win, unsubscribe, migrate } = setup();
	const queue = async () => {
		container.appendChild(document.createElement("div"));
		await Promise.resolve();
		container.dispatchEvent(new MouseEvent("pointermove"));
	};
	await Promise.resolve();
	await queue();
	expect(win.pending.size).toBe(2);
	const destination = migrate();
	expect(win.pending.size).toBe(0);
	await queue();
	expect(destination.pending.size).toBe(2);
	controller.destroy();
	expect(destination.pending.size).toBe(0);
	await queue();
	expect(destination.pending.size).toBe(0);
	expect(unsubscribe).toHaveBeenCalledOnce();
});

it("does not schedule pointer frames before loading or while disabled", async () => {
	const { controller, container, win, store } = setup();
	container.dispatchEvent(new MouseEvent("pointermove"));
	await Promise.resolve();
	controller.setMode("off");
	container.dispatchEvent(new MouseEvent("pointermove"));
	expect(win.pending.size).toBe(0);
	controller.destroy();
	await controller.reload();
	expect(store.get).toHaveBeenCalledOnce();
});

// Minimal Obsidian DOM extensions used by the actual layer renderer.
type Options = { cls?: string | string[]; text?: string; attr?: Record<string, string> };
function createEl(this: Element, tag: string, options: Options = {}) {
	const el = this.ownerDocument.createElement(tag);
	if (options.cls) el.className = Array.isArray(options.cls) ? options.cls.join(" ") : options.cls;
	if (options.text) el.textContent = options.text;
	for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, value);
	return this.appendChild(el);
}
Object.defineProperties(Element.prototype, {
	doc: { get() { return this.ownerDocument; } },
	createEl: { value: createEl },
	createDiv: { value(options: Options) { return createEl.call(this, "div", options); } },
	createSpan: { value(options: Options) { return createEl.call(this, "span", options); } },
	createSvg: { value: createEl },
	setCssProps: { value(props: Record<string, string>) {
		for (const [key, value] of Object.entries(props)) this.style.setProperty(key, value);
	} },
	toggleClass: { value(name: string, force: boolean) { this.classList.toggle(name, force); } },
	addClass: { value(name: string) { this.classList.add(name); } },
	removeClass: { value(name: string) { this.classList.remove(name); } },
	instanceOf: { value(ctor: typeof Element) { return this instanceof ctor; } },
});

function addPage({ container, result }: ReturnType<typeof setup>, number = 1) {
	const page = container.createDiv({ cls: "page", attr: { "data-page-number": String(number), "data-loaded": "true" } });
	page.createDiv({ cls: "canvasWrapper" });
	result.pages.set(number, [0, 1].map((index) => ({
		type: "text", rawIndex: index, page: number, pageIndexLabel: index + 1,
		bbox: { x: 0, y: 0.4 * index, width: 1, height: 0.3 },
	})));
	return page;
}

it("mounts once without measuring when arrows are off and restores a recycled page", async () => {
	const context = setup();
	const page = addPage(context);
	const measure = vi.spyOn(page, "clientWidth", "get");
	await Promise.resolve();
	const layer = page.querySelector(".mineru-page-layer")!;
	expect(layer.querySelectorAll(".mineru-box")).toHaveLength(2);
	expect(measure).not.toHaveBeenCalled();
	expect(context.win.pending.size).toBe(0);
	page.removeAttribute("data-loaded");
	layer.remove();
	await Promise.resolve();
	context.win.flush();
	await Promise.resolve();
	expect(page.querySelectorAll(".mineru-page-layer")).toHaveLength(1);
	expect(context.win.pending.size).toBe(0);
	context.controller.destroy();
	expect(page.querySelector(".mineru-page-layer")).toBeNull();
});

it("defers hidden pages and measures all live pages before mounting arrows", async () => {
	const context = setup();
	context.settings.showArrows = true;
	const pages = [addPage(context), addPage(context, 2)];
	await Promise.resolve();
	expect(context.container.querySelector(".mineru-page-layer")).toBeNull();
	for (const page of pages) {
		Object.defineProperties(page, {
			clientHeight: { value: 600 },
			clientWidth: { get() {
				expect(context.container.querySelector(".mineru-page-layer")).toBeNull();
				return 800;
			} },
		});
	}
	context.controller.setFile(context.view.file);
	context.win.flush();
	expect(context.container.querySelectorAll(".mineru-page-layer")).toHaveLength(2);
	expect(pages[0].querySelector(".mineru-arrows")?.getAttribute("viewBox")).toBe("0 0 1000 750");
	context.controller.destroy();
});

it("defers links, annotations, highlights and selected text to the viewer", async () => {
	const context = setup();
	const page = addPage(context);
	await Promise.resolve();
	const layer = page.querySelector<HTMLElement>(".mineru-page-layer")!;
	vi.spyOn(layer, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
	const rightClick = (el: Element) => el.dispatchEvent(new MouseEvent("contextmenu", {
		cancelable: true, bubbles: true, clientX: 5, clientY: 5,
	}));
	for (const native of [
		page.createEl("a").createSpan(), page.createDiv({ cls: "annotationLayer" }).createEl("section"),
		page.createDiv({ cls: "pdf-highlight" }), page.createDiv({ cls: "pdf-annotation" }),
	]) expect(rightClick(native)).toBe(true);
	const text = page.createSpan({ text: "selected text" });
	const range = document.createRange();
	range.selectNodeContents(text);
	document.getSelection()?.addRange(range);
	expect(rightClick(text)).toBe(true);
	document.getSelection()?.removeAllRanges();
	expect(openMenu).not.toHaveBeenCalled();
	expect(rightClick(text)).toBe(false);
	expect(openMenu).toHaveBeenCalledOnce();
	context.controller.destroy();
});

it("clears stale content synchronously when the same file object is renamed", async () => {
	const context = setup();
	const page = addPage(context);
	await Promise.resolve();
	expect(page.querySelector(".mineru-page-layer")).not.toBeNull();
	context.view.file!.path = "renamed.pdf";
	context.controller.setFile(context.view.file);
	expect(context.controller.result).toBeNull();
	expect(page.querySelector(".mineru-page-layer")).toBeNull();
	expect(context.store.get).toHaveBeenCalledTimes(2);
	context.controller.destroy();
	await Promise.resolve();
	expect(context.controller.result).toBeNull();
});

it("preserves existing box elements across display-only changes", async () => {
	const context = setup();
	const page = addPage(context);
	await Promise.resolve();
	const box = page.querySelector(".mineru-box")!;
	context.controller.setMode("hover");
	context.settings.fillOpacity = 0.45;
	context.settings.showIndexBadges = false;
	context.controller.refresh(false);
	const layer = page.querySelector<HTMLElement>(".mineru-mode-hover.mineru-hide-badges")!;
	expect(layer.style.getPropertyValue("--mineru-fill-alpha")).toBe("0.45");
	expect(layer.querySelector(".mineru-box")).toBe(box);
	context.controller.setMode("off");
	expect(page.querySelector(".mineru-box")).toBeNull();
	context.controller.destroy();
});

it("uses a toolbar button and one keyboard stop per page, in reading order", async () => {
	const context = setup();
	context.container.createDiv({ cls: "pdf-toolbar" });
	const page = addPage(context);
	context.result.pages.get(1).reverse();
	await Promise.resolve();
	const toolbar = context.container.querySelector<HTMLButtonElement>("button[data-mineru-toolbar-button]")!;
	expect(toolbar.getAttribute("aria-label")).toContain("all boxes");
	toolbar.click();
	expect(context.controller.mode).toBe("hover");
	const buttons = [...page.querySelectorAll<HTMLButtonElement>("button.mineru-box-index")];
	const first = buttons.find((el) => el.textContent === "1")!;
	const second = buttons.find((el) => el.textContent === "2")!;
	expect([first.tabIndex, second.tabIndex]).toEqual([0, -1]);
	expect(first.getAttribute("aria-label")).toContain("Text 1 on page 1");
	first.focus();
	first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
	expect(document.activeElement).toBe(second);
	expect([first.tabIndex, second.tabIndex]).toEqual([-1, 0]);
	second.click();
	expect(openMenu).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ pageIndexLabel: 2 }), expect.anything());
	context.controller.destroy();
	expect(context.container.querySelector("[data-mineru-toolbar-button]")).toBeNull();
});

it("keeps the live page selectable and only enables pointer events on visible badges", async () => {
	const styles = document.body.appendChild(document.createElement("style"));
	styles.textContent = readFileSync(join(__dirname, "..", "styles.css"), "utf8");
	const context = setup();
	const page = addPage(context);
	await Promise.resolve();
	const layer = page.querySelector(".mineru-page-layer")!;
	const badge = page.querySelector(".mineru-box-index")!;
	const label = page.querySelector(".mineru-box-label")!;
	expect(getComputedStyle(layer).pointerEvents).toBe("none");
	expect(getComputedStyle(badge).pointerEvents).toBe("auto");
	expect(getComputedStyle(label).pointerEvents).toBe("none");
	context.controller.setMode("hover");
	expect(getComputedStyle(badge).pointerEvents).toBe("none");
	badge.parentElement!.classList.add("mineru-is-hovered");
	expect(getComputedStyle(badge).pointerEvents).toBe("auto");
	context.controller.destroy();
});
