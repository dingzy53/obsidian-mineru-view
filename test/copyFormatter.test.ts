import { describe, expect, it } from "vitest";
import { formatBoxForCopy, formatFormulaBoxForCopy, formatTableBoxForCopy } from "../src/copy/copyFormatter";
import { normalizeMinerUBoxes } from "../src/mineru/boxNormalizer";
import type { NormalizedBox } from "../src/mineru/domain";
import { ATTENTION, BERT, loadFixture } from "./fixtures";

function box(partial: Partial<NormalizedBox>): NormalizedBox {
	return {
		rawIndex: 0,
		pageIndexLabel: 1,
		page: 1,
		type: "text",
		bbox: { x: 0, y: 0, width: 1, height: 1 },
		markdown: "",
		formula: null,
		...partial,
	};
}

/** A table box from the content of its `<tr>`s. */
function tableBox(...rows: string[]): NormalizedBox {
	const html = `<table>${rows.map((row) => `<tr>${row}</tr>`).join("")}</table>`;
	return box({ type: "table", markdown: html, tableFormats: { html } });
}

/** The copied TSV as a grid. */
function tsvGrid(table: NormalizedBox): string[][] {
	return formatTableBoxForCopy(table, "tsv").split("\n").map((line) => line.split("\t"));
}

function latexRows(table: NormalizedBox): string[] {
	return formatTableBoxForCopy(table, "latex").split("\n").slice(1, -1);
}

const TABLE = '<table><tr><td>Model</td><td>BLEU</td></tr><tr><td>A &amp; B</td><td><eq>d_{model} \\cdot 2</eq> | 5%</td></tr></table>';

describe("formulas", () => {
	it("wraps a display formula in $$", () => {
		const equation = box({ type: "equation", markdown: "E=mc^2", formula: "E=mc^2" });
		expect(formatBoxForCopy(equation)).toBe("$$\nE=mc^2\n$$");
		expect(formatFormulaBoxForCopy(equation, "with-dollar")).toBe("$$\nE=mc^2\n$$");
		expect(formatFormulaBoxForCopy(equation, "without-dollar")).toBe("E=mc^2");
	});

	it("does not double-wrap", () => {
		const equation = box({ type: "interline_equation", formula: "$$ a+b $$" });
		expect(formatFormulaBoxForCopy(equation, "with-dollar")).toBe("$$\na+b\n$$");
		expect(formatFormulaBoxForCopy(equation, "without-dollar")).toBe("a+b");
	});

	it("wraps an inline formula in single dollars", () => {
		expect(formatBoxForCopy(box({ type: "inline_equation", markdown: "x^2", formula: "x^2" }))).toBe("$x^2$");
	});

	it("keeps distinct formulas intact and recognizes a literal dollar", () => {
		const pair = box({ type: "equation", formula: "$a$ + $b$" });
		expect(formatFormulaBoxForCopy(pair, "without-dollar")).toBe("$a$ + $b$");
		expect(formatBoxForCopy(pair)).toBe("$a$ + $b$");
		const money = box({ type: "inline_equation", formula: String.raw`$x + \$5$` });
		expect(formatFormulaBoxForCopy(money, "without-dollar")).toBe(String.raw`x + \$5`);
		expect(formatBoxForCopy(box({ type: "equation", formula: "  " }))).toBe("");
	});

	it("copies text as it is", () => {
		expect(formatBoxForCopy(box({ markdown: "  Hello $x$ world \n" }))).toBe("Hello $x$ world");
	});
});

describe("tables", () => {
	const table = box({ type: "table", markdown: TABLE, tableFormats: { html: TABLE } });

	it("returns the HTML", () => {
		expect(formatTableBoxForCopy(table, "html")).toBe(TABLE);
	});

	it("converts HTML to Markdown", () => {
		expect(formatTableBoxForCopy(table, "markdown")).toBe(
			["| Model | BLEU |", "| --- | --- |", "| A & B | $d_{model} \\cdot 2$ \\| 5% |"].join("\n"),
		);
	});

	it("converts HTML to TSV", () => {
		expect(formatTableBoxForCopy(table, "tsv")).toBe("Model\tBLEU\nA & B\t$d_{model} \\cdot 2$ | 5%");
	});

	it("converts HTML to LaTeX", () => {
		expect(formatTableBoxForCopy(table, "latex")).toBe(
			"\\begin{tabular}{cc}\nModel & BLEU \\\\\nA \\& B & $d_{model} \\cdot 2$ | 5\\%\n\\end{tabular}",
		);
	});

	it("prefers a format MinerU provided", () => {
		const provided = box({ type: "table", markdown: TABLE, tableFormats: { html: TABLE, markdown: "| a |" } });
		expect(formatTableBoxForCopy(provided, "markdown")).toBe("| a |");
	});

	it("handles a real table from the fixture", () => {
		const real = normalizeMinerUBoxes(loadFixture(ATTENTION)).find((candidate) => candidate.type === "table");
		expect(real).toBeDefined();
		const markdown = formatTableBoxForCopy(real as NormalizedBox, "markdown").split("\n");
		expect(markdown[0]).toBe("| Layer Type | Complexity per Layer | Sequential Operations | Maximum Path Length |");
		expect(markdown[1]).toBe("| --- | --- | --- | --- |");
		expect(markdown.length).toBeGreaterThan(3);
	});
});

describe("table text and formulas", () => {
	it("keeps comparisons intact across math and prose boundaries", () => {
		const table = tableBox("<td><eq>a < b</eq> and <eq>c > d</eq></td><td><eq class='x'>p < 0.05</eq> <sup>*</sup></td>");
		expect(tsvGrid(table)).toEqual([["$a < b$ and $c > d$", "$p < 0.05$ *"]]);
		expect(latexRows(table)).toEqual(["$a < b$ and $c > d$ & $p < 0.05$ *"]);
		expect(formatTableBoxForCopy(table, "markdown")).toContain("| $a < b$ and $c > d$ | $p < 0.05$ * |");
	});

	it("decodes entities before normalizing whitespace, including inside math", () => {
		const table = tableBox("<td>A&#10;B&#x0a;C&#13;D&apos;s</td><td><eq>a&#9;&lt; b</eq></td>");
		expect(tsvGrid(table)).toEqual([["A B C D's", "$a < b$"]]);
		expect(formatTableBoxForCopy(table, "markdown")).toBe("| A B C D's | $a < b$ |\n| --- | --- |");
	});

	it("protects Markdown columns while preserving LaTeX norms", () => {
		const table = tableBox(String.raw`<td><eq>\|x\|_2</eq></td><td>a|b</td>`);
		expect(formatTableBoxForCopy(table, "markdown").split("\n")[0]).toBe(String.raw`| $\\\|x\\\|_2$ | a\|b |`);
		expect(tsvGrid(table)).toEqual([[String.raw`$\|x\|_2$`, "a|b"]]);
	});

	it("round-trips escaped Markdown pipes without splitting a column", () => {
		const table = tableBox(String.raw`<td><eq>\|x\|_2</eq></td><td>a|b</td>`);
		const markdown = formatTableBoxForCopy(table, "markdown");
		expect(tsvGrid(box({ type: "table", markdown }))).toEqual(tsvGrid(table));
		const even = box({ type: "table", markdown: String.raw`| a\\| b\|c |` });
		expect(tsvGrid(even)).toEqual([["a\\\\", "b|c"]]);
	});

	it("preserves literal private-use characters in prose and math", () => {
		const table = tableBox("<td>\uE000A\uE001 <eq>\uE000B\uE001</eq></td>");
		expect(tsvGrid(table)).toEqual([["\uE000A\uE001 $\uE000B\uE001$"]]);
	});
});

describe("tables with merged cells", () => {
	const cells = (...texts: string[]): string => texts.map((text) => `<td>${text}</td>`).join("");

	it("leaves the positions below a rowspan empty", () => {
		expect(tsvGrid(tableBox('<td rowspan="2">a</td><td>b</td>', cells("c"), cells("d", "e")))).toEqual([
			["a", "b"],
			["", "c"],
			["d", "e"],
		]);
		expect(tsvGrid(tableBox('<td>a</td><td rowspan="2">b</td><td>c</td>', cells("d", "e")))).toEqual([
			["a", "b", "c"],
			["d", "", "e"],
		]);
	});

	it("ends a rowspan at the last row", () => {
		expect(tsvGrid(tableBox(cells("a", "b"), '<td rowspan="3">c</td><td>d</td>'))).toEqual([
			["a", "b"],
			["c", "d"],
		]);
	});

	it("leaves the positions beside a colspan empty", () => {
		const table = tableBox('<td>a</td><th colspan="2">b</th><td>c</td>', '<td colspan="4">all</td>', cells("d", "e", "f", "g"));
		expect(formatTableBoxForCopy(table, "markdown")).toBe(
			["| a | b |  | c |", "| --- | --- | --- | --- |", "| all |  |  |  |", "| d | e | f | g |"].join("\n"),
		);
		expect(formatTableBoxForCopy(table, "tsv")).toBe("a\tb\t\tc\nall\t\t\t\nd\te\tf\tg");
		expect(formatTableBoxForCopy(table, "latex")).toBe(
			"\\begin{tabular}{cccc}\na & \\multicolumn{2}{c}{b} & c \\\\\n\\multicolumn{4}{c}{all} \\\\\nd & e & f & g\n\\end{tabular}",
		);
	});

	it("places a cell that spans rows and columns", () => {
		const table = tableBox('<td rowspan="2" colspan="2">a</td><td>b</td>', cells("c"), cells("d", "e", "f"));
		expect(tsvGrid(table)).toEqual([
			["a", "", "b"],
			["", "", "c"],
			["d", "e", "f"],
		]);
		// Only the row with the text gets \multicolumn; below it the cells are empty.
		expect(latexRows(table)).toEqual(["\\multicolumn{2}{c}{a} & b \\\\", " &  & c \\\\", "d & e & f"]);
	});

	it("handles rowspans that are active at the same time", () => {
		expect(
			tsvGrid(tableBox('<td rowspan="3">a</td><td rowspan="2">b</td><td>c</td>', cells("d"), cells("e", "f"), cells("g", "h", "i"))),
		).toEqual([
			["a", "b", "c"],
			["", "", "d"],
			["", "e", "f"],
			["g", "h", "i"],
		]);
	});

	it("ends a rowspan on time when a row before it is too short", () => {
		expect(
			tsvGrid(tableBox('<td>a</td><td>b</td><td rowspan="2">c</td>', cells("d"), cells("e", "f", "g"))),
		).toEqual([
			["a", "b", "c"],
			["d", "", ""],
			["e", "f", "g"],
		]);
	});

	it("keeps every text when a colspan runs into a rowspan", () => {
		const table = tableBox('<td>a</td><td rowspan="3">b</td><td>c</td>', '<td colspan="2">d</td><td>e</td>', cells("f", "g"));
		expect(tsvGrid(table)).toEqual([
			["a", "b", "c"],
			["d", "", "e"],
			["f", "", "g"],
		]);
		expect(latexRows(table)[1]).toBe("\\multicolumn{2}{c}{d} & e \\\\");
	});

	it("keeps an empty row only when a rowspan reaches into it", () => {
		expect(tsvGrid(tableBox('<td rowspan="2">a</td><td>b</td>', "", "", cells("c", "d")))).toEqual([
			["a", "b"],
			[""],
			["c", "d"],
		]);
	});

	it.each([
		["colspan=2", 2],
		["colspan='2'", 2],
		['class="x" COLSPAN = " 2 "', 2],
		['colspan="0"', 1],
		['colspan="-2"', 1],
		['colspan="two"', 1],
		['colspan=""', 1],
		["colspan", 1],
		['data-colspan="2"', 1],
		['title="note colspan=3"', 1],
		['title="a > b colspan=3" colspan=2', 2],
		['colspan="3abc"', 1],
		[`colspan="${"9".repeat(400)}"`, 1000],
	])("reads the attribute %s", (attribute, width) => {
		const [row] = tsvGrid(tableBox(`<td ${attribute}>a</td><td>b</td>`));
		expect(row.indexOf("b")).toBe(width);
	});

	it("reads rowspan=0 as down to the last row", () => {
		expect(tsvGrid(tableBox("<td rowspan=0>a</td><td>b</td>", cells("c"), cells("d")))).toEqual([
			["a", "b"],
			["", "c"],
			["", "d"],
		]);
	});

	it("escapes the text inside \\multicolumn", () => {
		const table = tableBox('<td colspan="2">A &amp; B_1 {5%} \\ | <eq>x_{1} \\cdot 2</eq></td>', cells("c", "d"));
		expect(latexRows(table)[0]).toBe(
			"\\multicolumn{2}{c}{A \\& B\\_1 \\{5\\%\\} \\textbackslash{} | $x_{1} \\cdot 2$} \\\\",
		);
		expect(formatTableBoxForCopy(table, "markdown").split("\n")[0]).toBe("| A & B_1 {5%} \\ \\| $x_{1} \\cdot 2$ |  |");
	});

	it("keeps the output small for absurd spans, without losing text", () => {
		const wide = tableBox(...Array.from({ length: 200 }, () => '<td colspan="1000">x</td>'.repeat(50)));
		const diagonal = tableBox(...Array.from({ length: 3000 }, () => '<td rowspan="5000">x</td>'));
		for (const [table, count] of [[wide, 200 * 50], [diagonal, 3000]] as const) {
			for (const format of ["markdown", "tsv", "latex"] as const) {
				const text = formatTableBoxForCopy(table, format);
				expect(text.length).toBeLessThan(1_000_000);
				expect(text.match(/x/g)?.length).toBe(count);
			}
		}
	});

	it("keeps nested text in the outer cell and keeps later rows and columns", () => {
		const inner = "<table><tr><td>one</td><td>two</td></tr></table>";
		const html = `<table><tr><td rowspan=2>${inner}</td><td>out</td></tr><tr><td>row2</td></tr></table>`;
		const table = box({ type: "table", markdown: "Before " + html + " after" });
		expect(tsvGrid(table)).toEqual([["one two", "out"], ["", "row2"]]);
		expect(formatTableBoxForCopy(table, "html")).toBe(html);
	});

	it("ends both open and numbered spans at row-group boundaries", () => {
		const html = `<table>
			<thead><tr><th rowspan="0">H</th><th>V</th></tr><tr><th>V2</th></tr></thead>
			<tbody><tr><td rowspan="3">r1</td><td>1</td></tr></tbody>
			<tbody><tr><td rowspan="0">r2</td><td>2</td></tr></tbody>
			<tfoot><tr><td>total</td><td>3</td></tr></tfoot></table>`;
		expect(tsvGrid(box({ type: "table", markdown: html }))).toEqual([
			["H", "V"], ["", "V2"], ["r1", "1"], ["r2", "2"], ["total", "3"],
		]);
	});

	it("does not throw on malformed or nested tables", () => {
		for (const html of [
			"<table></table>",
			'<table><tr><td colspan="2">a</table>',
			'<table><tr><td rowspan="2">a</td></tr><tr></tr></table>',
			'<table><tr><td rowspan="2"><table><tr><td colspan="3">in</td></tr></table></td><td>out</td></tr></table>',
		]) {
			for (const format of ["markdown", "tsv", "latex"] as const) {
				expect(() => formatTableBoxForCopy(box({ type: "table", tableFormats: { html } }), format)).not.toThrow();
			}
		}
	});

	it("does not pad short TSV rows", () => {
		expect(formatTableBoxForCopy(tableBox(cells("a", "b", "c"), cells("d"), ""), "tsv")).toBe("a\tb\tc\nd");
	});
});

describe("merged cells in the fixtures", () => {
	const tables = [ATTENTION, BERT].flatMap((name) =>
		normalizeMinerUBoxes(loadFixture(name)).filter((candidate) => candidate.tableFormats?.html),
	);
	const find = (text: string): NormalizedBox =>
		tables.find((table) => table.tableFormats?.html?.includes(text)) as NormalizedBox;

	it("aligns the BLEU table of the Attention paper", () => {
		const table = find("Training Cost (FLOPs)");
		expect(formatTableBoxForCopy(table, "markdown").split("\n").slice(0, 3)).toEqual([
			"| Model | BLEU |  | Training Cost (FLOPs) |  |",
			"| --- | --- | --- | --- | --- |",
			"|  | EN-DE | EN-FR | EN-DE | EN-FR |",
		]);
		expect(tsvGrid(table).slice(0, 2)).toEqual([
			["Model", "BLEU", "", "Training Cost (FLOPs)", ""],
			["", "EN-DE", "EN-FR", "EN-DE", "EN-FR"],
		]);
		expect(latexRows(table).slice(0, 2)).toEqual([
			"Model & \\multicolumn{2}{c}{BLEU} & \\multicolumn{2}{c}{Training Cost (FLOPs)} \\\\",
			" & EN-DE & EN-FR & EN-DE & EN-FR \\\\",
		]);
	});

	it("puts the values of the Attention variations table under their headers", () => {
		const grid = tsvGrid(find("positional embedding instead of sinusoids"));
		const column = (header: string): number => grid[0].indexOf(header);
		const lastOfC = grid.find((row) => row.includes("4.75")) as string[];
		expect([lastOfC[0], lastOfC[column("$d_{ff}$")], lastOfC[column("PPL (dev)")]]).toEqual(["", "4096", "4.75"]);
		const e = grid.find((row) => row[0] === "(E)") as string[];
		expect([e[column("PPL (dev)")], e[column("BLEU (dev)")]]).toEqual(["4.92", "25.7"]);
	});

	it("keeps a full-width row of the BERT SQuAD table in one row", () => {
		expect(tsvGrid(find("Top Leaderboard Systems"))[2]).toEqual(["Top Leaderboard Systems (Dec 10th, 2018)", "", "", "", ""]);
	});

	it("gives every row of every table the same width", () => {
		expect(tables).toHaveLength(12);
		for (const table of tables) {
			const widths = formatTableBoxForCopy(table, "markdown")
				.split("\n")
				.map((line) => line.split(/(?<!\\)\|/).length - 2);
			expect(new Set(widths).size).toBe(1);

			const spec = /^\\begin\{tabular\}\{(c+)\}/.exec(formatTableBoxForCopy(table, "latex"))?.[1].length;
			expect(spec).toBe(widths[0]);
			for (const row of latexRows(table)) {
				const separators = row.match(/(?<!\\)&/g)?.length ?? 0;
				const merged = [...row.matchAll(/\\multicolumn\{(\d+)\}/g)].reduce((sum, match) => sum + Number(match[1]) - 1, 0);
				expect(separators + 1 + merged).toBe(spec);
			}
		}
	});
});

describe("character references", () => {
	it("keeps a reference that is not a code point as text", () => {
		const huge = `&#${"9".repeat(400)};`;
		expect(formatTableBoxForCopy(tableBox(`<td>&#x110000; ${huge} &#x10FFFF; &#65;</td>`), "tsv")).toBe(
			`&#x110000; ${huge} \u{10FFFF} A`,
		);
	});
});
