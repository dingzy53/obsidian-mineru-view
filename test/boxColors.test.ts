import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BOX_FALLBACK_COLOR, BOX_TYPE_COLORS, getBoxForeground, createBoxTypeColorCss, getBoxColor, toRgbChannels } from "../src/overlay/boxColors";

describe("box colors", () => {
	it("uses MinerU's palette", () => {
		expect(getBoxColor("text")).toBe("rgb(153, 13, 77)");
		expect(getBoxColor(" Table ")).toBe("rgb(204, 204, 0)");
		expect(getBoxColor("never_seen")).toBe("rgb(230, 26, 26)");
		expect(toRgbChannels(BOX_FALLBACK_COLOR)).toEqual([230, 26, 26]);
	});

	it("maintains at least 4.5 to 1 contrast on every badge", () => {
		for (const [type, rgb] of Object.entries({ ...BOX_TYPE_COLORS, fallback: BOX_FALLBACK_COLOR })) {
			const weights = [0.2126, 0.7152, 0.0722];
			const luminance = toRgbChannels(rgb).reduce((sum, byte, i) => {
				const value = byte / 255;
				return sum + weights[i] * (value > 0.04045 ? Math.pow((value + 0.055) / 1.055, 2.4) : value / 12.92);
			}, 0);
			const foreground = getBoxForeground(type) === "#000" ? 0 : 1;
			const ratio = (Math.max(luminance, foreground) + 0.05) / (Math.min(luminance, foreground) + 0.05);
			expect(ratio, type).toBeGreaterThanOrEqual(4.5);
		}
		expect(getBoxForeground("fallback")).toBe("#fff");
	});

	it("is what styles.css carries", () => {
		const css = readFileSync(join(__dirname, "..", "styles.css"), "utf8");
		const block = /\/\* BEGIN type colors \*\/\n([\s\S]*?)\n\/\* END type colors \*\//.exec(css);
		expect(block?.[1]).toBe(createBoxTypeColorCss());
		// The fallback of styles.css is the palette's fallback color.
		expect(css).toContain(`--mineru-box-rgb: ${toRgbChannels(BOX_FALLBACK_COLOR).join(", ")};`);
	});

	it("keeps Formula/Image and Heading/Image-caption swatch colors distinct", () => {
		expect(getBoxColor("equation")).not.toBe(getBoxColor("image"));
		expect(getBoxColor("paragraph_title")).not.toBe(getBoxColor("image_caption"));
		expect(getBoxColor("image")).not.toBe(getBoxColor("image_footnote"));
	});
});
