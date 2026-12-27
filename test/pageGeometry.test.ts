import { beforeEach, expect, it, vi } from "vitest";
import type { App, TFile } from "obsidian";
import { PageGeometry } from "../src/pdf/pageGeometry";

const getDocument = vi.hoisted(() => vi.fn());
vi.mock("obsidian", () => ({ loadPdfJs: async () => ({ getDocument }) }));

const readBinary = vi.fn(async () => new ArrayBuffer(0));
const app = { vault: { readBinary } } as unknown as App;
const file = (path = "a.pdf", mtime = 0) => ({ path, stat: { mtime, size: 20 } }) as TFile;
const view = [10, 20, 610, 800];
const getPage = vi.fn(async () => ({ view }));
const destroy = vi.fn(async () => {});
let geometry: PageGeometry;

beforeEach(() => {
	vi.clearAllMocks();
	geometry = new PageGeometry(app);
	getDocument.mockImplementation(() => ({ promise: Promise.resolve({ numPages: 3, getPage }), destroy }));
});

it("shares active loads, then caches only page dimensions by file version", async () => {
	await Promise.all([geometry.getPageView(file(), 1), geometry.getPageView(file(), 2)]);
	expect(destroy).toHaveBeenCalledOnce();
	expect(await geometry.getPageView(file(), 1)).toEqual(view);
	expect(getDocument).toHaveBeenCalledOnce();
	await geometry.getPageView(file("a.pdf", 1), 1);
	expect(getDocument).toHaveBeenCalledTimes(2);
	expect(destroy).toHaveBeenCalledTimes(2);
});

it("releases rejected loading tasks and retries the next copy", async () => {
	getDocument.mockImplementationOnce(() => ({ promise: Promise.reject(new Error("incomplete")), destroy }));
	await expect(geometry.getPageView(file(), 1)).rejects.toThrow("incomplete");
	expect(destroy).toHaveBeenCalledOnce();
	expect(await geometry.getPageView(file(), 1)).toEqual(view);
});

it("reports stale result page numbers before calling pdf.js", async () => {
	await expect(geometry.getPageView(file(), 4)).rejects.toThrow("pages 1–3");
	expect(getPage).not.toHaveBeenCalled();
	expect(destroy).toHaveBeenCalledOnce();
});

it("does not interrupt another PDF and ignores a page returned after disable", async () => {
	let resume!: () => void;
	getPage.mockImplementationOnce(() => new Promise((resolve) => { resume = () => resolve({ view }); }));
	const first = geometry.getPageView(file(), 1);
	await vi.waitFor(() => expect(getPage).toHaveBeenCalledOnce());
	expect(await geometry.getPageView(file("b.pdf"), 2)).toEqual(view);
	expect(destroy).toHaveBeenCalledOnce();
	geometry.destroy();
	resume();
	await expect(first).rejects.toThrow("disabled");
	expect(destroy).toHaveBeenCalledTimes(2);
	await expect(geometry.getPageView(file(), 1)).rejects.toThrow("disabled");
});

it("does not start a new task after the vault is closed", async () => {
	const pending = geometry.getPageView(file(), 1);
	geometry.destroy();
	await expect(pending).rejects.toThrow("disabled");
	expect(getDocument).not.toHaveBeenCalled();
});
