import { Menu, Notice, type App, type TFile } from "obsidian";
import type { NormalizedBox, TableCopyTextFormat } from "../mineru/domain";
import { formatBoxTypeLabel, isFormulaBoxType, isTableBoxType, isVisualBoxType } from "../overlay/boxes";
import type { PageGeometry } from "../pdf/pageGeometry";
import { normalizedBoxToPdfRect } from "../pdf/rect";
import type { MinerUResult, ResultStore } from "../results/store";
import { createTableFormatter, formatBoxForCopy, formatFormulaBoxForCopy, isInlineFormulaBox } from "./copyFormatter";
import { asAttachmentLink, buildRectSubpath, sanitizeAlias } from "./links";

export interface BoxMenuContext {
	app: App;
	store: ResultStore;
	geometry: PageGeometry;
	/** The PDF the box belongs to. */
	file: TFile;
	result: MinerUResult;
	/** The window the box is in (a popout has its own clipboard focus). */
	win: Window;
}

const TABLE_FORMATS: Array<{ format: TableCopyTextFormat; title: string }> = [
	{ format: "markdown", title: "Copy table as Markdown" },
	{ format: "html", title: "Copy table as HTML" },
	{ format: "latex", title: "Copy table as LaTeX" },
	{ format: "tsv", title: "Copy table as TSV" },
];

/** The menu of a box: copy its content, a link to its region, or an embed. */
export function openBoxMenu(context: BoxMenuContext, box: NormalizedBox, event: MouseEvent): void {
	const menu = new Menu();
	const typeLabel = formatBoxTypeLabel(box.type);
	menu.addItem((item) => item.setTitle(`${typeLabel} ${box.pageIndexLabel} · page ${box.page}`).setIsLabel(true));

	const copy = (title: string, icon: string, text: () => string | Promise<string>, what: string): void => {
		menu.addItem((item) =>
			item
				.setTitle(title)
				.setIcon(icon)
				.onClick(() => void copyToClipboard(context.win, text, what)),
		);
	};

	if (isFormulaBoxType(box.type)) {
		const latex = formatFormulaBoxForCopy(box, "without-dollar");
		if (latex) {
			const title = isInlineFormulaBox(box) ? "Copy formula with $" : "Copy formula with $$";
			copy(title, "sigma", () => formatFormulaBoxForCopy(box, "with-dollar"), "Formula");
			copy("Copy formula as LaTeX", "code", () => latex, "LaTeX");
		}
	} else if (isTableBoxType(box.type)) {
		const formatTable = createTableFormatter(box);
		for (const { format, title } of TABLE_FORMATS) {
			const text = formatTable(format);
			if (text) copy(title, "table", () => text, "Table");
		}
	} else if (!isVisualBoxType(box.type)) {
		const text = formatBoxForCopy(box);
		if (text) copy("Copy text", "copy", () => text, "Text");
	}

	menu.addSeparator();
	const attachmentLink = (file: TFile, embed: boolean, subpath = "", alias?: string): string =>
		asAttachmentLink(context.app.fileManager.generateMarkdownLink(file, "", subpath, alias), embed);
	const region = async (embed: boolean) => {
		const view = await context.geometry.getPageView(context.file, box.page);
		const subpath = buildRectSubpath(box.page, normalizedBoxToPdfRect(box.bbox, view));
		return attachmentLink(context.file, embed, subpath, embed ? undefined : sanitizeAlias(`${typeLabel} p.${box.page}`));
	};
	copy("Copy link to region", "link", () => region(false), "Link");

	// Obsidian's own PDF embed ignores `rect` and shows the whole page (checked
	// in 1.15), so a box whose picture MinerU exported embeds that picture.
	const image = context.store.imageFile(context.result, box);
	if (image) {
		copy(
			"Copy image embed",
			"image",
			() => attachmentLink(image, true),
			"Image embed",
		);
	}
	copy(
		"Copy page embed",
		"file-text",
		() => region(true),
		"Page embed",
	);

	if (event.type === "click" && event.detail === 0 && event.target && (event.target as Node).instanceOf(Element)) {
		const button = event.target as Element;
		const { left, bottom } = button.getBoundingClientRect();
		menu.showAtPosition({ x: left, y: bottom }, button.doc);
	} else {
		menu.showAtMouseEvent(event);
	}
}

async function copyToClipboard(win: Window, text: () => string | Promise<string>, what: string): Promise<void> {
	let timer: number | undefined;
	let progress: Notice | undefined;
	try {
		const value = text();
		if (typeof value !== "string") {
			timer = win.setTimeout(() => { progress = new Notice("Reading PDF page dimensions…", 0); }, 600);
		}
		const content = typeof value === "string" ? value : await value;
		try {
			await win.navigator.clipboard.writeText(content);
		} catch (error) {
			// The user may have switched Obsidian windows during the PDF read.
			const focused = activeWindow;
			if (focused === win || !focused.document.hasFocus()) throw error;
			await focused.navigator.clipboard.writeText(content);
		}
		new Notice(`${what} copied.`, 1500);
	} catch (error) {
		console.error("MinerU: copy failed", error);
		new Notice(`Could not copy: ${error instanceof Error ? error.message : String(error)}`);
	} finally {
		if (timer !== undefined) win.clearTimeout(timer);
		progress?.hide();
	}
}
