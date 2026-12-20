const { test, expect } = require('@playwright/test');
const {
    gotoHome,
    dismissWelcomeDialogIfPresent,
    openAboutWindow,
    openSettingsWindow,
} = require('../utils');

test.describe('Profile window', () => {
    test.beforeEach(async ({ page, baseURL }) => {
        await gotoHome(page, baseURL);
        await dismissWelcomeDialogIfPresent(page);
        await page.evaluate(() => {
            localStorage.setItem('languagePreference', 'de');
            window.appI18n?.setLanguagePreference?.('de');
        });
    });

    test('opens from About and provides curated profile sections without CV download', async ({
        page,
    }) => {
        const aboutWindow = await openAboutWindow(page, 10000);
        await expect(aboutWindow).toBeVisible();
        await expect(aboutWindow.getByText(/Softwareentwickler.*\.NET.*Backend/i)).toBeVisible();

        await aboutWindow.locator('.about-action-button--primary').click();

        const profileWindow = page.locator('.profile-window-shell').last();
        await expect(profileWindow).toBeVisible({ timeout: 10000 });
        await expect(profileWindow.locator('.profile-intro')).toContainText(
            'Softwareentwickler – .NET / Backend / Cloud'
        );
        await expect(profileWindow.locator('[data-profile-panel="profile"]')).toBeVisible();

        await profileWindow.locator('[data-profile-tab="experience"]').click();
        await expect(profileWindow.locator('[data-profile-panel="experience"]')).toContainText(
            'WinWorker GmbH'
        );
        await expect(profileWindow.locator('[data-profile-panel="experience"]')).toContainText(
            'Azure Functions'
        );

        await profileWindow.locator('[data-profile-tab="education"]').click();
        await expect(profileWindow.locator('[data-profile-panel="education"]')).toContainText(
            'IBB'
        );
        await expect(profileWindow.locator('[data-profile-panel="education"]')).toContainText(
            'HTML, CSS, SQL und PHP'
        );

        await profileWindow.locator('[data-profile-tab="projects"]').click();
        await expect(profileWindow.locator('[data-profile-panel="projects"]')).toContainText(
            'Marormur/Website'
        );

        const downloadLinks = await profileWindow.locator('a[download], a[href$=".pdf"]').count();
        expect(downloadLinks).toBe(0);
        await expect(profileWindow).not.toContainText('Lebenslauf.pdf');
    });

    test('is linked from Settings info and follows language changes', async ({ page }) => {
        const settingsWindow = await openSettingsWindow(page, 10000);
        await expect(settingsWindow).toBeVisible();
        await settingsWindow.locator('[data-settings-page="general"]').first().click();
        await settingsWindow.locator('[data-section="general-info"]').first().click();

        const profileButton = settingsWindow.locator('.settings-profile-button');
        await expect(profileButton).toBeVisible({ timeout: 5000 });
        await profileButton.click();

        const profileWindow = page.locator('.profile-window-shell').last();
        await expect(profileWindow).toBeVisible({ timeout: 10000 });
        await expect(profileWindow.locator('.profile-app-title')).toHaveText('Profil');

        await page.evaluate(() => window.appI18n?.setLanguagePreference?.('en'));
        await expect(profileWindow.locator('.profile-app-title')).toHaveText('Profile');
        await expect(profileWindow.locator('.profile-app-subtitle')).toContainText(
            'Profile and career of Marvin Temmen.'
        );

        await page.evaluate(() => window.appI18n?.setLanguagePreference?.('de'));
    });
});
