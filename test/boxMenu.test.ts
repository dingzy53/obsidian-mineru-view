import { afterEach, expect, it, vi } from "vitest";
import { openBoxMenu, type BoxMenuContext } from "../src/copy/boxMenu";
import type { NormalizedBox } from "../src/mineru/domain";

const actions = new Map<string, () => void>();
vi.mock("obsidian", () => ({
	Menu: class {
		addItem(build: (item: unknown) => void) {
			let title: string;
			const item = {
				setTitle(value: string) { title = value; return item; },
				setIcon: () => item,
				setIsLabel: () => item,
				onClick(callback: () => void) { actions.set(title, callback); },
			};
			build(item);
		}
		addSeparator() {}
		showAtMouseEvent() {}
	},
	Notice: class {},
}));

afterEach(() => { vi.unstubAllGlobals(); });

function open(box: Partial<NormalizedBox>, pageView = async () => [0, 0, 600, 800]) {
	actions.clear();
	const writeText = vi.fn(async (_text: string) => {});
	const context = {
		app: { fileManager: {
			generateMarkdownLink: (_file: unknown, _source: string, subpath: string, alias?: string) =>
				`![${alias ?? "paper"}](paper.pdf${subpath})`,
		} },
		geometry: { getPageView: pageView },
		store: { imageFile: () => null },
		win: { navigator: { clipboard: { writeText } }, setTimeout, clearTimeout },
	};
	openBoxMenu(context as unknown as BoxMenuContext, {
		markdown: "", page: 1, pageIndexLabel: 1, bbox: { x: 0.25, y: 0.5, width: 0.5, height: 0.5 }, ...box,
	} as NormalizedBox, {} as MouseEvent);
	return writeText;
}

it("labels formula delimiters and skips empty formula actions", async () => {
	const writeText = open({ type: "inline_equation", formula: "x" });
	actions.get("Copy formula with $")!();
	await Promise.resolve();
	expect(writeText).toHaveBeenCalledWith("$x$");
	open({ type: "equation", formula: "y" });
	expect(actions.has("Copy formula with $$")).toBe(true);
	open({ type: "equation", formula: " " });
	expect([...actions.keys()]).toEqual(["Copy link to region", "Copy page embed"]);
});

it("offers all four formats of a merged table", async () => {
	const writeText = open({ type: "table", markdown: "<table><tr><td colspan=2>x</td></tr></table>" });
	expect([...actions.keys()].filter((key) => key.startsWith("Copy table"))).toHaveLength(4);
	actions.get("Copy table as TSV")!();
	await Promise.resolve();
	expect(writeText).toHaveBeenCalledWith("x\t");
});

it("uses the vault's generated attachment links and includes the page rectangle", async () => {
	const writeText = open({ type: "image" });
	actions.get("Copy link to region")!();
	actions.get("Copy page embed")!();
	await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
	expect(writeText).toHaveBeenCalledWith("[Image p.1](paper.pdf#page=1&rect=150,0,450,400)");
	expect(writeText).toHaveBeenCalledWith("![paper](paper.pdf#page=1&rect=150,0,450,400)");
});

it("retries from a different focused window when clipboard focus changes", async () => {
	const writeText = open({ type: "image" });
	writeText.mockRejectedValueOnce(new Error("Window has lost focus"));
	const retry = vi.fn();
	vi.stubGlobal("activeWindow", { document: { hasFocus: () => true }, navigator: { clipboard: { writeText: retry } } });
	actions.get("Copy link to region")!();
	await vi.waitFor(() => expect(retry).toHaveBeenCalledWith("[Image p.1](paper.pdf#page=1&rect=150,0,450,400)"));
});
