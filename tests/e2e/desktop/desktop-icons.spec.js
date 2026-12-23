/**
 * Desktop Icons E2E Tests
 * Tests that desktop icons are rendered correctly with the programmatic system.
 */

const { test, expect } = require('@playwright/test');
const { gotoHome, dismissWelcomeDialogIfPresent } = require('../utils');

test.describe('Desktop Icons - Basic', () => {
    test('desktop icons are rendered', async ({ page, baseURL }) => {
        await gotoHome(page, baseURL);

        // Check that desktop-icons container exists
        const desktopIcons = page.locator('#desktop-icons');
        await expect(desktopIcons).toBeVisible();

        // Check that shortcuts are rendered
        const shortcuts = desktopIcons.locator('.desktop-icon-button');
        const count = await shortcuts.count();

        console.log('Desktop shortcuts count:', count);
        expect(count).toBeGreaterThan(0);

        // Get all shortcut IDs
        const shortcutIds = await shortcuts.evaluateAll(elements =>
            elements.map(el => el.getAttribute('data-item-id'))
        );

        console.log('Desktop shortcut IDs:', shortcutIds);

        // Should include at least the known mandatory shortcut(s)
        expect(shortcutIds).toContain('projects');
    });

    test('can open desktop icon window via double click', async ({ page, baseURL }) => {
        await gotoHome(page, baseURL);

        // Open with double click to match desktop interaction behavior.
        const firstIcon = page.locator('#desktop-icons .desktop-icon-button').first();
        await expect(firstIcon).toBeVisible();
        await firstIcon.dblclick();

        // Check if any app window (multi-window) is visible
        const anyModal = page.locator('.modal.multi-window:not(.hidden)').first();
        await expect(anyModal).toBeVisible();
    });

    test('projects shortcut opens Finder in GitHub projects view', async ({ page, baseURL }) => {
        await gotoHome(page, baseURL);
        await dismissWelcomeDialogIfPresent(page);
        // Wait for the asynchronous session restore so the shortcut cannot race
        // with a late restore that opens a second Finder window.
        await page.waitForFunction(() => window.__SESSION_RESTORED === true, { timeout: 15000 });

        const projectsIcon = page.locator(
            '#desktop-icons .desktop-icon-button[data-item-id="projects"]'
        );
        await expect(projectsIcon).toBeVisible();
        await projectsIcon.dblclick();

        await page.waitForFunction(() => {
            const wins = window.WindowRegistry?.getAllWindows?.('finder') || [];
            const win = wins[wins.length - 1];
            const tabs = win?.tabs;
            const activeTab =
                (win?.activeTabId && tabs?.get?.(win.activeTabId)) ||
                tabs?.values?.().next?.().value;
            return activeTab?.source === 'github';
        });

        const finderWindow = page.locator('.multi-window[id^="window-finder-"]').last();
        await expect(finderWindow).toBeVisible();
        await expect(page.locator('#projects-modal')).toHaveClass(/hidden/);
    });
});
