import { expect, it, vi } from "vitest";
import { TFile, TFolder, type App } from "obsidian";
import { ResultStore } from "../src/results/store";

vi.mock("obsidian", () => ({
	TFile: class {}, TFolder: class {}, normalizePath: (path: string) => path,
}));

const valid = JSON.stringify({
	schema: "docvortex.middle.2.0",
	pages: [{ blocks: [{ type: "image", bbox: [0, 0, 1, 1], image_path: "images/fig.png" }] }],
});

function setup(basename = "paper") {
	const paths = new Map<string, TFolder | TFile>();
	const content = new Map<TFile, string>();
	const pdf = { basename } as TFile;
	const folder = (path: string): TFolder => {
		const existing = paths.get(path);
		if (existing instanceof TFolder) return existing;
		const item = Object.assign(new TFolder(), { name: path.split("/").pop(), path, children: [] });
		paths.set(path, item);
		if (path.includes("/")) folder(path.slice(0, path.lastIndexOf("/"))).children.push(item);
		return item;
	};
	const add = (name: string, value: string) => {
		const path = `MinerU/${basename}/${name}`;
		const file = Object.assign(new TFile(), { path, name: name.split("/").pop() });
		folder(path.slice(0, path.lastIndexOf("/"))).children.push(file);
		paths.set(path, file);
		content.set(file, value);
		return file;
	};
	const read = vi.fn(async (file: TFile) => content.get(file));
	const vault = { getAbstractFileByPath: (path: string) => paths.get(path), read };
	const store = new ResultStore({ vault } as unknown as App, () => "MinerU");
	return { pdf, add, store, read, content };
}

it.each(["auto", "vlm", "hybrid_auto"])("finds layouts and images under %s", async (dir) => {
	const { pdf, add, store, read } = setup();
	add(`${dir}/a.json`, "{}");
	add(`${dir}/paper_middle.json`, valid);
	const image = add(`${dir}/images/fig.png`, "");
	const { result } = await store.get(pdf);
	expect(result?.folder).toBe(`MinerU/paper/${dir}`);
	expect(read).toHaveBeenCalledOnce();
	expect(store.imageFile(result!, result!.pages.get(1)![0])).toBe(image);
});

it("skips malformed candidates and prefers flat results", async () => {
	const { pdf, add, store } = setup();
	add("middle_json.json", "{");
	add("other.json", valid);
	add("auto/paper_middle.json", valid);
	expect((await store.get(pdf)).result?.jsonPath).toBe("MinerU/paper/other.json");
});

it("distinguishes missing, excluded, malformed, unsupported and empty layouts", async () => {
	const { pdf, add, store, read, content } = setup();
	const message = async () => {
		store.clear();
		const lookup = await store.get(pdf);
		return lookup.result ? "" : lookup.message;
	};
	expect(await message()).toContain("Put the PDF");
	add("structured_content.json", valid);
	expect(await message()).toContain("No layout JSON");
	expect(read).not.toHaveBeenCalled();
	const file = add("middle_json.json", "{");
	expect(await message()).toContain("parse");
	content.set(file, "{}");
	expect(await message()).toContain("supported");
	content.set(file, JSON.stringify({ schema: "docvortex.middle", pages: [] }));
	expect(await message()).toContain("No layout boxes");
});

it("shares pending loads, then reads fresh exports after invalidation or reload", async () => {
	const { pdf, add, store, read, content } = setup(" paper ");
	const file = add("auto/paper_middle.json", valid);
	const first = store.get(pdf);
	expect(store.get(pdf)).toBe(first);
	expect((await first).result?.types).toEqual(["image"]);
	expect(store.invalidatePath("Elsewhere/ paper /a")).toBeNull();
	expect(store.get(pdf)).toBe(first);
	content.set(file, valid.replace('"image"', '"formula"'));
	expect(store.invalidatePath(file.path)).toBe("MinerU/ paper ");
	expect((await store.get(pdf)).result?.counts.get("formula")).toBe(1);
	expect(store.invalidatePath("MinerU")).toBe("*");
	await store.get(pdf);
	store.clear();
	await store.get(pdf);
	expect(read).toHaveBeenCalledTimes(4);
});

it("evicts old results while keeping recently requested layouts", async () => {
	const { pdf, add, store, read } = setup();
	add("middle_json.json", valid);
	const first = store.get(pdf);
	for (let index = 0; index < 40; index++) {
		await store.get({ basename: `other-${index}` } as TFile);
		expect(store.get(pdf)).toBe(first);
	}
	for (let index = 0; index < 16; index++) await store.get({ basename: `new-${index}` } as TFile);
	expect(store.get(pdf)).not.toBe(first);
	expect(read).toHaveBeenCalledTimes(2);
});
