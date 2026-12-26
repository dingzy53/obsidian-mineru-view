// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { FileView } from "obsidian";
import { OverlayController, type OverlayHost } from "../src/overlay/controller";
import { DEFAULT_SETTINGS } from "../src/settingsModel";

vi.mock("obsidian", () => ({}));

function frames() {
	let next = 1;
	const pending = new Map<number, FrameRequestCallback>();
	return {
		MutationObserver,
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
		controller, container, settings, result, store, unsubscribe, win,
		migrate() {
			win = frames();
			move();
			return win;
		},
	};
}

afterEach(() => { document.body.replaceChildren(); });

it("cancels both frames in the old window and resumes in the destination", async () => {
	const { controller, container, win, unsubscribe, migrate } = setup();
	const queue = async () => {
		container.appendChild(document.createElement("div"));
		await Promise.resolve();
		container.dispatchEvent(new MouseEvent("pointermove"));
	};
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
