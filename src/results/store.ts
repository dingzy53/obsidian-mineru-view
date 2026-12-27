import { TFile, TFolder, normalizePath, type App } from "obsidian";
import { normalizeMinerUBoxes } from "../mineru/boxNormalizer";
import type { NormalizedBox } from "../mineru/domain";
import { isMiddleJson, orderJsonCandidates } from "../mineru/selectRawJson";
import { getRenderablePageBoxes, groupBoxesByPage } from "../overlay/boxes";
import { candidateBoxImagePaths, resultFolderFor, resultFolderOfPath, resultImagePath } from "./paths";

/** A PDF's MinerU layout, ready to draw. */
export interface MinerUResult {
	/** Vault path of the result folder, e.g. `MinerU/paper`. */
	folder: string;
	/** Vault path of the JSON the boxes came from. */
	jsonPath: string;
	/** Boxes to draw, by 1-based page number. */
	pages: Map<number, NormalizedBox[]>;
	/** Block types present, in order of first appearance. */
	types: string[];
	/** Boxes per type, for the legend. */
	counts: Map<string, number>;
}

export type ResultLookup = { result: MinerUResult } | { result: null; message: string };

// Search only known CLI output folders. The flat vault layout always wins.
const CACHE_LIMIT = 16;
const CLI_FOLDERS = ["auto", "vlm", "hybrid_auto", "ocr", "txt", "hybrid_ocr"];

/**
 * Finds and caches MinerU results: `<results folder>/<pdf basename>/`, reading
 * `middle_json.json` or, failing that, any other JSON that is a middle JSON
 * (never `structured_content.json`, see `selectRawJson.ts`).
 */
export class ResultStore {
	private readonly cache = new Map<string, Promise<ResultLookup>>();

	constructor(
		private readonly app: App,
		private readonly getRoot: () => string,
	) {}

	/** The result folder a PDF maps to, whether or not it exists. */
	folderFor(pdf: TFile): string {
		return normalizePath(resultFolderFor(this.getRoot(), pdf.basename));
	}

	/** The PDF's result or a reason it could not be loaded. Never rejects. */
	get(pdf: TFile): Promise<ResultLookup> {
		const folder = this.folderFor(pdf);
		let result = this.cache.get(folder);
		if (!result) {
			result = this.load(folder).catch((error: unknown): ResultLookup => {
				console.error(`MinerU: could not read the result in "${folder}"`, error);
				return { result: null, message: `Could not read the MinerU result in "${folder}".` };
			});
		} else {
			this.cache.delete(folder);
		}
		this.cache.set(folder, result);
		if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
		return result;
	}

	/**
	 * Drops what a changed vault path makes stale. Returns the affected result
	 * folder, `"*"` when everything was dropped, or null when nothing was.
	 */
	invalidatePath(path: string): string | null {
		const root = normalizePath(this.getRoot());
		const affected = resultFolderOfPath(this.getRoot(), path);
		if (affected === null) return null;
		const folder = normalizePath(affected);
		if (folder === root) {
			this.cache.clear();
			return "*";
		}
		this.cache.delete(folder);
		return folder;
	}

	clear(): void {
		this.cache.clear();
	}

	/**
	 * The vault file of a box's image, or null when it was not exported. Tries
	 * each of `candidateBoxImagePaths`, so a JSON without `image_path` still
	 * finds MinerU's `images/page_N_<type>_K.jpg`.
	 */
	imageFile(result: MinerUResult, box: NormalizedBox): TFile | null {
		for (const candidate of candidateBoxImagePaths(box)) {
			const file = this.app.vault.getAbstractFileByPath(normalizePath(resultImagePath(result.folder, candidate)));
			if (file instanceof TFile) return file;
		}
		return null;
	}

	private async load(folderPath: string): Promise<ResultLookup> {
		const folder = this.app.vault.getAbstractFileByPath(folderPath);
		if (!(folder instanceof TFolder)) {
			return { result: null, message: `Put the PDF's MinerU output in "${folderPath}".` };
		}

		let problem: string | undefined;
		const subfolders = new Map(folder.children.filter((child) => child instanceof TFolder).map((child) => [child.name, child]));
		for (const directory of [folder, ...CLI_FOLDERS.map((name) => subfolders.get(name))]) {
			if (!directory) continue;
			const files = new Map(directory.children.filter((child) => child instanceof TFile).map((file) => [file.name, file]));
			for (const name of orderJsonCandidates([...files.keys()])) {
				const file = files.get(name);
				if (!file) continue;
				try {
					const parsed: unknown = JSON.parse(await this.app.vault.read(file));
					if (!isMiddleJson(parsed)) {
						problem ??= `"${file.path}" is not a supported MinerU middle JSON.`;
						continue;
					}
					const boxes = normalizeMinerUBoxes(parsed);
					if (!boxes.length) {
						problem ??= `No layout boxes found in "${file.path}".`;
						continue;
					}
					const pages = groupBoxesByPage(boxes);
					const counts = new Map<string, number>();
					for (const [page, pageBoxes] of pages) {
						const drawn = getRenderablePageBoxes(pageBoxes);
						pages.set(page, drawn);
						for (const box of drawn) counts.set(box.type, (counts.get(box.type) ?? 0) + 1);
					}
					return { result: { folder: directory.path, jsonPath: file.path, pages, types: [...counts.keys()], counts } };
				} catch {
					problem ??= `Could not read or parse "${file.path}". Check that the export finished.`;
				}
			}
		}
		return { result: null, message: problem ?? `No layout JSON in "${folderPath}". Include middle_json.json or the CLI's *_middle.json.` };
	}
}
