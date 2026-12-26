import { Modal, Setting, type App } from "obsidian";
import type { MinerUSettings } from "../settingsModel";
import { distinctTypeLabels } from "./boxes";

export interface LegendContext {
	/** File name of the PDF. */
	title: string;
	types: Array<{ type: string; count: number }>;
	onClose(): void;
	getSettings(): MinerUSettings;
	setTypeHidden(type: string, hidden: boolean): void;
	setShowBadges(value: boolean): void;
	setShowArrows(value: boolean): void;
}

/**
 * The legend: what each color means, with a switch per block type. Hidden
 * types are saved in settings and apply to every PDF.
 */
export class LegendModal extends Modal {
	constructor(
		app: App,
		private readonly context: LegendContext,
	) {
		super(app);
	}

	override onOpen(): void {
		const { contentEl, context } = this;
		this.setTitle("MinerU layout");
		this.modalEl.addClass("mineru-legend");
		contentEl.createEl("p", { cls: "mineru-legend-file", text: context.title });

		const settings = context.getSettings();
		new Setting(contentEl)
			.setName("Reading-order numbers")
			.addToggle((toggle) => toggle.setValue(settings.showIndexBadges).onChange((value) => context.setShowBadges(value)));
		new Setting(contentEl)
			.setName("Reading-order arrows")
			.addToggle((toggle) => toggle.setValue(settings.showArrows).onChange((value) => context.setShowArrows(value)));

		new Setting(contentEl).setName("Block types").setHeading();
		const hidden = new Set(settings.hiddenTypes);
		const labels = distinctTypeLabels(context.types.map(({ type }) => type));
		for (const { type, count } of context.types) {
			const row = new Setting(contentEl)
				.setName(labels.get(type)!)
				.setDesc(count === 1 ? "1 box" : `${count} boxes`)
				.addToggle((toggle) =>
					toggle.setValue(!hidden.has(type)).onChange((value) => context.setTypeHidden(type, !value)),
				);
			row.settingEl.addClass("mineru-legend-row");
			row.nameEl.createSpan({ cls: "mineru-legend-swatch", attr: { "data-mineru-box-type": type }, prepend: true });
		}
	}

	override onClose(): void {
		this.contentEl.empty();
		this.context.onClose();
	}
}
