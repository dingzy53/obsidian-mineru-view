import type { PdfBox } from "../pdf/rect";

/** `#page=N&rect=x1,y1,x2,y2`, the subpath Obsidian's PDF viewer understands. */
export function buildRectSubpath(page: number, rect: PdfBox): string {
	return `#page=${page}&rect=${rect.join(",")}`;
}

/** Obsidian can generate an embed for attachments. Honor the requested action. */
export function asAttachmentLink(generated: string, embed: boolean): string {
	return (embed ? "!" : "") + generated.replace(/^!/, "");
}

/** Avoid punctuation that changes the meaning of a wikilink alias. */
export function sanitizeAlias(label: string): string {
	return label.replace(/[[\]|]/g, " ").replace(/\s+/g, " ").trim();
}
