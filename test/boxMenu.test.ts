import { expect, it, vi } from "vitest";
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

function open(box: Partial<NormalizedBox>) {
	actions.clear();
	const writeText = vi.fn(async (_text: string) => {});
	const context = {
		app: { metadataCache: { fileToLinktext: () => "paper.pdf" } },
		store: { imageFile: () => null },
		win: { navigator: { clipboard: { writeText } } },
	};
	openBoxMenu(context as unknown as BoxMenuContext, {
		markdown: "", page: 1, pageIndexLabel: 1, ...box,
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
