import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileView, type App, type PluginManifest } from "obsidian";
import MinerUPlugin from "../src/main";

const overlay = vi.hoisted(() => ({
	start: vi.fn(), destroy: vi.fn(), reload: vi.fn(), refresh: vi.fn(), setFile: vi.fn(), resultFolder: "MinerU/paper",
}));

vi.mock("../src/overlay/controller", () => ({
	OverlayController: class { constructor() { return overlay; } },
}));
vi.mock("obsidian", () => ({
	Plugin: class {
		private cleanup: Array<() => void> = [];
		constructor(readonly app: App) {}
		register(fn: () => void) { this.cleanup.push(fn); }
		unload() { this.cleanup.splice(0).reverse().forEach((fn) => fn()); }
		registerEvent = vi.fn();
		addCommand = vi.fn();
		addSettingTab = vi.fn();
		loadData = vi.fn();
		saveData = vi.fn();
	},
	PluginSettingTab: class {},
	Modal: class {},
	FileView: class {},
	normalizePath: (path: string) => path,
	debounce(fn: () => void, delay: number) {
		let timer: ReturnType<typeof setTimeout>;
		const cancel = () => clearTimeout(timer);
		return Object.assign(() => {
			cancel();
			timer = setTimeout(fn, delay);
		}, { cancel });
	},
}));

function setup() {
	const events = new Map<string, (file?: { path: string }) => void>();
	const on = (name: string, callback: () => void) => events.set(name, callback);
	const getLeavesOfType = vi.fn(() => [{ view: Object.create(FileView.prototype) as FileView }]);
	const app = {
		workspace: { on, onLayoutReady: (fn: () => void) => on("ready", fn), getLeavesOfType },
		vault: { on },
	};
	const plugin = new MinerUPlugin(app as unknown as App, {} as PluginManifest);
	return { plugin, events, getLeavesOfType };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it("cannot register after unloading while settings load", async () => {
	const { plugin, events } = setup();
	const loading = plugin.onload();
	plugin.unload();
	await loading;
	expect(events.size).toBe(0);
});

it("ignores layout readiness after disable", async () => {
	const { plugin, events, getLeavesOfType } = setup();
	await plugin.onload();
	plugin.unload();
	events.get("ready")!();
	expect(events.has("create")).toBe(false);
	expect(getLeavesOfType).not.toHaveBeenCalled();
});

it("cancels the pending scan and result reload on unload", async () => {
	const { plugin, events, getLeavesOfType } = setup();
	await plugin.onload();
	events.get("ready")!();
	events.get("layout-change")!();
	events.get("modify")!({ path: "MinerU/paper/middle_json.json" });
	expect(vi.getTimerCount()).toBe(2);
	plugin.unload();
	vi.runAllTimers();
	expect(getLeavesOfType).toHaveBeenCalledOnce();
	expect(overlay.destroy).toHaveBeenCalledOnce();
	expect(overlay.reload).not.toHaveBeenCalled();
});

it("forgets a closed view before running queued reloads", async () => {
	const { plugin, events, getLeavesOfType } = setup();
	await plugin.onload();
	events.get("ready")!();
	events.get("modify")!({ path: "MinerU/paper/middle_json.json" });
	getLeavesOfType.mockReturnValue([]);
	events.get("layout-change")!();
	vi.runAllTimers();
	expect(overlay.destroy).toHaveBeenCalledOnce();
	expect(overlay.reload).not.toHaveBeenCalled();
	plugin.unload();
});

it("applies fast changes immediately but persists the snapshots in order", async () => {
	const { plugin, events } = setup();
	await plugin.onload();
	events.get("ready")!();
	let finish!: () => void;
	const save = vi.mocked(plugin.saveData).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
	const first = plugin.updateSettings({ ...plugin.settings, fillOpacity: 0.1 });
	const second = plugin.updateSettings({ ...plugin.settings, showArrows: true });
	expect(overlay.refresh.mock.calls).toEqual([[false], [true]]);
	await Promise.resolve();
	expect(save).toHaveBeenCalledOnce();
	finish();
	await Promise.all([first, second]);
	expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ fillOpacity: 0.1, showArrows: true }));
	plugin.unload();
});
