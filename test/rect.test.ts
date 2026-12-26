import { describe, expect, it } from "vitest";
import { asAttachmentLink, buildRectSubpath, sanitizeAlias } from "../src/copy/links";
import { normalizedBoxToPdfRect } from "../src/pdf/rect";

describe("normalizedBoxToPdfRect", () => {
	it("flips y on a US Letter page", () => {
		// Left quarter to half across, 10% to 30% down.
		expect(normalizedBoxToPdfRect({ x: 0.25, y: 0.1, width: 0.25, height: 0.2 }, [0, 0, 612, 792])).toEqual([
			153, 554, 306, 713,
		]);
	});

	it("covers the page for the full box", () => {
		expect(normalizedBoxToPdfRect({ x: 0, y: 0, width: 1, height: 1 }, [0, 0, 612, 792])).toEqual([0, 0, 612, 792]);
	});

	it("honours a view box with a non-zero origin", () => {
		expect(normalizedBoxToPdfRect({ x: 0.5, y: 0, width: 0.5, height: 0.5 }, [10, 20, 210, 420])).toEqual([
			110, 220, 210, 420,
		]);
	});
});

describe("attachment links", () => {
	it("builds a PDF subpath without changing the coordinate order", () => {
		expect(buildRectSubpath(3, [153, 554, 306, 713])).toBe("#page=3&rect=153,554,306,713");
	});

	it("keeps brackets and pipes out of the alias", () => {
		expect(sanitizeAlias("x|y [z]")).toBe("x y z");
	});

	it.each(["[[paper.pdf#page=3]]", "[paper](paper.pdf#page=3)", "[image](images/fig%201.jpg)"])(
		"handles links and embeds in the vault's preferred syntax for %s", (link) => {
			expect(asAttachmentLink("!" + link, false)).toBe(link);
			expect(asAttachmentLink("!" + link, true)).toBe("!" + link);
			expect(asAttachmentLink(link, true)).toBe("!" + link);
		},
	);
});
