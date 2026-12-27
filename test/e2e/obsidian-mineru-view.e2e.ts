import { browser, expect } from '@wdio/globals';
import { describe, it } from 'mocha';

describe('MinerU View E2E', function () {
	it('loads the mineru-view plugin cleanly', async function () {
		const enabled = await browser.executeObsidian(({ app }) => {
			const plugins = (app as unknown as { plugins: { enabledPlugins: Set<string> } }).plugins;
			return plugins.enabledPlugins.has('mineru-view');
		});
		expect(enabled).toBe(true);
	});

	it('toggles reading-order arrows setting via command', async function () {
		const initial = await browser.executeObsidian(({ app }) => {
			const plugin = (app as unknown as { plugins: { plugins: Record<string, { settings: { showArrows: boolean } }> } }).plugins.plugins['mineru-view'];
			return plugin?.settings.showArrows;
		});

		await browser.executeObsidianCommand('mineru-view:toggle-reading-order-arrows');

		const toggled = await browser.executeObsidian(({ app }) => {
			const plugin = (app as unknown as { plugins: { plugins: Record<string, { settings: { showArrows: boolean } }> } }).plugins.plugins['mineru-view'];
			return plugin?.settings.showArrows;
		});
		expect(typeof initial).toBe('boolean');
		expect(toggled).toBe(!initial);
	});

	it('registers its settings tab', async function () {
		const hasTab = await browser.executeObsidian(({ app }) => {
			const setting = (app as unknown as { setting?: { pluginTabs?: { id: string }[] } }).setting;
			return Boolean(setting?.pluginTabs?.some((tab) => tab.id === 'mineru-view'));
		});
		expect(hasTab).toBe(true);
	});

	it('restores a recycled PDF layer and removes all controls when disabled', async function () {
		this.timeout(60000);
		const page = browser.getObsidianPage();
		await page.openFile('Layout.pdf');
		const mounted = () => browser.execute(() =>
			document.querySelectorAll('.mineru-page-layer .mineru-box').length === 2 &&
			Boolean(document.querySelector('button[data-mineru-toolbar-button]:not(.mineru-no-result)')),
		);
		await browser.waitUntil(mounted, { timeout: 20000, timeoutMsg: 'No MinerU layout on Layout.pdf' });
		await browser.execute(() => document.querySelector<HTMLButtonElement>('[data-mineru-toolbar-button]')!.click());
		await browser.$('.mineru-page-layer.mineru-mode-hover').waitForExist();
		await browser.executeObsidianCommand('mineru-view:cycle-layout-mode');
		await browser.$('.mineru-page-layer').waitForExist({ reverse: true });
		await browser.executeObsidianCommand('mineru-view:layout-mode-all');
		await browser.waitUntil(mounted);

		// Reproduce the DOM removal performed by pdf.js on page reset.
		await browser.execute(() => document.querySelector('.mineru-page-layer')!.remove());
		await browser.waitUntil(mounted);
		await browser.executeObsidianCommand('mineru-view:show-layout-legend');
		await browser.$('.mineru-legend-row').waitForExist();
		const labels = await browser.execute(() =>
			Array.from(document.querySelectorAll('.mineru-legend-row .setting-item-name'), (el) => el.textContent?.trim()),
		);
		expect(labels).toEqual(['Title', 'Text']);
		try {
			await page.disablePlugin('mineru-view');
			await browser.waitUntil(async () => browser.execute(() =>
				!document.querySelector('.mineru-page-layer, .mineru-toolbar-button, .mineru-legend'),
			));
		} finally {
			await page.enablePlugin('mineru-view');
		}
		await browser.waitUntil(mounted);
	});
});
