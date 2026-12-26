import { loadPdfJs, type App, type TFile } from "obsidian";
import type { PdfBox } from "./rect";

/** The part of pdf.js used here. `loadPdfJs()` is typed `any`. */
interface PdfJsLike {
	getDocument(source: { data: ArrayBuffer }): { promise: Promise<PdfDocumentLike>; destroy(): Promise<void> };
}

interface PdfDocumentLike {
	numPages: number;
	getPage(pageNumber: number): Promise<{ view: number[] }>;
}

interface PendingDocument {
	document: Promise<PdfDocumentLike>;
	task?: ReturnType<PdfJsLike["getDocument"]>;
	readers: number;
}

/**
 * Use loadPdfJs on vault bytes only while copying. Concurrent callers share
 * a load of the same file. Keep only the small view boxes between copies.
 */
export class PageGeometry {
	private readonly pending = new Map<string, PendingDocument>();
	private readonly views = new Map<string, PdfBox>();
	private destroyed = false;

	constructor(private readonly app: App) {}

	async getPageView(file: TFile, pageNumber: number): Promise<PdfBox> {
		this.checkActive();
		const key = `${file.path}\n${file.stat.mtime}\n${file.stat.size}`;
		const pageKey = `${key}\n${pageNumber}`;
		const cached = this.views.get(pageKey);
		if (cached) return cached;

		let entry = this.pending.get(key);
		if (!entry) {
			const created: PendingDocument = {
				readers: 0,
				document: this.load(file, (task) => { created.task = task; }),
			};
			this.pending.set(key, created);
			entry = created;
		}
		entry.readers++;
		try {
			const pdf = await entry.document;
			this.checkActive();
			if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pdf.numPages) {
				throw new Error(`Layout page ${pageNumber} is outside this PDF (pages 1–${pdf.numPages}). Check the result folder.`);
			}
			const { view } = await pdf.getPage(pageNumber);
			this.checkActive();
			const [x1, y1, x2, y2] = view;
			const box: PdfBox = [x1, y1, x2, y2];
			if (!box.every(Number.isFinite) || x2 <= x1 || y2 <= y1) {
				throw new Error(`Invalid PDF page dimensions on page ${pageNumber}.`);
			}
			this.views.set(pageKey, box);
			if (this.views.size > 128) this.views.delete(this.views.keys().next().value!);
			return box;
		} finally {
			if (--entry.readers === 0 && this.pending.delete(key)) this.release(entry);
		}
	}

	destroy(): void {
		this.destroyed = true;
		this.views.clear();
		for (const entry of this.pending.values()) this.release(entry);
		this.pending.clear();
	}

	private checkActive(): void {
		if (this.destroyed) throw new Error("MinerU View was disabled.");
	}

	private release(entry: PendingDocument): void {
		void entry.task?.destroy().catch((error: unknown) => console.warn("MinerU: PDF cleanup failed", error));
	}

	private async load(file: TFile, track: (task: ReturnType<PdfJsLike["getDocument"]>) => void): Promise<PdfDocumentLike> {
		const pdfjs = (await loadPdfJs()) as PdfJsLike;
		this.checkActive();
		const data = await this.app.vault.readBinary(file);
		this.checkActive();
		const task = pdfjs.getDocument({ data });
		track(task);
		return task.promise;
	}
}
