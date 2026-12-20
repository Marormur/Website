const { test, expect } = require('@playwright/test');
const {
    gotoHome,
    waitForAppReady,
    dismissWelcomeDialogIfPresent,
    openAboutWindow,
    openSettingsWindow,
} = require('../utils');

test.describe('Profile window', () => {
    test.beforeEach(async ({ page, baseURL }) => {
        await gotoHome(page, baseURL);
        await waitForAppReady(page);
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
        await expect(aboutWindow).toContainText('.NET / WPF / Azure');
        await expect(aboutWindow).not.toContainText('IBB');
        await expect(aboutWindow).not.toContainText('Weiterbildung');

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

    test('does not duplicate the Finder entry in Launchpad after opening Profile', async ({
        page,
    }) => {
        await page.evaluate(() => window.ProfileWindow?.focusOrCreate?.());
        await page.waitForSelector('.profile-window-shell', { state: 'visible', timeout: 5000 });

        await page.evaluate(() => window.WindowManager?.open?.('launchpad-modal'));
        await page.waitForSelector('#launchpad-apps-grid button', { timeout: 5000 });

        const labels = await page.evaluate(() =>
            Array.from(document.querySelectorAll('#launchpad-apps-grid button'))
                .map(button => (button.textContent || '').trim())
                .filter(Boolean)
        );

        // Finder is labeled "Sucher" in German and "Finder" in English locales.
        const finderEntries = labels.filter(label => label === 'Sucher' || label === 'Finder');
        expect(finderEntries).toHaveLength(1);
        expect(labels.filter(label => label === 'Profil')).toHaveLength(1);
    });
});
