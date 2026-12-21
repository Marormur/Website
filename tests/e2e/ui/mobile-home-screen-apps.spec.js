const { test, expect } = require('@playwright/test');
const { gotoHome, waitForAppReady, dismissWelcomeDialogIfPresent } = require('../utils');

test.describe('Mobile home screen apps', () => {
    test.beforeEach(async ({ page, baseURL }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.addInitScript(() => {
            window.localStorage.setItem('uiModePreference', 'mobile');
        });
        await gotoHome(page, baseURL);
        await waitForAppReady(page);
        await dismissWelcomeDialogIfPresent(page);
        await expect
            .poll(() => page.evaluate(() => document.documentElement.getAttribute('data-ui-mode')))
            .toBe('mobile');
    });

    test('lists all apps and opens the profile window from the home screen', async ({ page }) => {
        const windowIds = await page
            .locator('.mobile-home-app-icon')
            .evaluateAll(elements =>
                elements.map(element => element.getAttribute('data-window-id'))
            );

        expect(windowIds).toEqual(
            expect.arrayContaining([
                'finder-modal',
                'terminal',
                'text-modal',
                'calendar-modal',
                'image-modal',
                'settings-modal',
                'profile-modal',
                'code-editor-modal',
                'preview-modal',
            ])
        );

        const profileIcon = page.locator('.mobile-home-app-icon[data-window-id="profile-modal"]');
        await expect(profileIcon).toBeVisible();
        await profileIcon.click();

        const profileWindow = page.locator('.profile-window-shell').last();
        await expect(profileWindow).toBeVisible({ timeout: 10000 });
    });
});
