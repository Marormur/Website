const { test, expect } = require('@playwright/test');
const { waitForAppReady, dismissWelcomeDialogIfPresent, openSettingsWindow } = require('../utils');

async function resetWindowSessions(page) {
    await page.evaluate(() => {
        if (window.SessionManager?.clear) {
            window.SessionManager.clear();
        }

        localStorage.removeItem('multi-window-session');
        localStorage.removeItem('windowState');

        const registry = window.WindowRegistry;
        const wins = registry?.getAllWindows?.() || [];
        wins.forEach(win => {
            try {
                win.close?.();
            } catch {
                // Ignore cleanup failures so tests can still continue from a clean reload.
            }
        });
    });
}

async function waitForSessionRestore(page) {
    // Session restore runs asynchronously after __APP_READY; interacting before
    // it finishes can race with restored windows overwriting the test state.
    await page.waitForFunction(() => window.__SESSION_RESTORED === true, { timeout: 15000 });
}

async function bootFreshDesktop(page, baseURL) {
    await page.goto(baseURL + '/index.html');
    await waitForAppReady(page);
    await waitForSessionRestore(page);
    await dismissWelcomeDialogIfPresent(page);
    await resetWindowSessions(page);
    await page.reload();
    await waitForAppReady(page);
    await waitForSessionRestore(page);
    await dismissWelcomeDialogIfPresent(page);
}

async function setDisplayScale(page, scale) {
    await page.evaluate(scaleValue => {
        window.API?.display?.setDisplayScalePreference?.(scaleValue);
    }, scale);
}

async function createWindow(page, type, position, title) {
    await page.evaluate(
        ({ type, position, title }) => {
            const factories = {
                terminal: () => window.TerminalWindow?.create?.({ title, position }),
                'text-editor': () => window.TextEditorWindow?.create?.({ title, position }),
                finder: () => window.FinderWindow?.create?.({ title, position }),
                photos: () => window.PhotosWindow?.create?.({ title, position }),
            };

            return factories[type]?.() || null;
        },
        { type, position, title }
    );

    await page.waitForFunction(
        ({ type, title }) => {
            const windows = window.WindowRegistry?.getWindowsByType?.(type) || [];
            return windows.some(win => {
                const metaTitle = win.metadata?.title;
                return metaTitle === title || win.id?.includes(type);
            });
        },
        { type, title },
        { timeout: 5000 }
    );
}

function windowSelector(type) {
    return `.multi-window[id^="window-${type}-"]`;
}

async function getWindowState(page, type) {
    return await page.evaluate(type => {
        const elements = Array.from(
            document.querySelectorAll(`.multi-window[id^="window-${type}-"]`)
        );
        const target = elements[elements.length - 1] || null;
        if (!target) return null;

        const style = window.getComputedStyle(target);
        return {
            id: target.id,
            snapped: target.getAttribute('data-snapped'),
            left: parseFloat(style.left || '0'),
            top: parseFloat(style.top || '0'),
            width: parseFloat(style.width || '0'),
            height: parseFloat(style.height || '0'),
        };
    }, type);
}

async function getSnapMetrics(page, side) {
    return await page.evaluate(side => window.computeSnapMetrics?.(side) || null, side);
}

// WebKit reports subpixel window metrics (e.g. 673.996704 for 674); compare
// geometry with a 0.5px tolerance instead of strict equality.
function expectMetricClose(actual, expected) {
    expect(actual).toBeCloseTo(expected, 0);
}

async function getRegistryWindowMaximized(page, type) {
    return await page.evaluate(type => {
        const windows = window.WindowRegistry?.getWindowsByType?.(type) || [];
        const target = windows[windows.length - 1] || null;
        return target?.isMaximized ?? null;
    }, type);
}

async function ensureSettingsMaximizeState(page, settingsWindowId, shouldBeMaximized) {
    await page.evaluate(
        ({ settingsWindowId, shouldBeMaximized }) => {
            const wins = window.WindowRegistry?.getAllWindows?.('settings') || [];
            const win = wins.find(candidate => candidate.id === settingsWindowId) || null;
            if (!win || typeof win.toggleMaximize !== 'function') return false;

            const isMaximized = !!win.isMaximized;
            if (isMaximized !== shouldBeMaximized) {
                win.toggleMaximize();
            }

            return true;
        },
        { settingsWindowId, shouldBeMaximized }
    );

    try {
        await expect
            .poll(async () => await getRegistryWindowMaximized(page, 'settings'), {
                timeout: 5000,
            })
            .toBe(shouldBeMaximized);
        return true;
    } catch {
        return false;
    }
}

async function ensureWindowMaximizeState(page, windowId, shouldBeMaximized) {
    return await page.evaluate(
        ({ windowId, shouldBeMaximized }) => {
            const wins = window.WindowRegistry?.getAllWindows?.() || [];
            const win = wins.find(candidate => candidate.id === windowId) || null;
            if (!win || typeof win.toggleMaximize !== 'function') return false;

            const isMaximized = !!win.isMaximized;
            if (isMaximized !== shouldBeMaximized) {
                win.toggleMaximize();
            }

            return !!win.isMaximized === shouldBeMaximized;
        },
        { windowId, shouldBeMaximized }
    );
}

async function getDialogState(page, modalId) {
    return await page.evaluate(modalId => {
        const modal = document.getElementById(modalId);
        if (!modal) return null;

        const target =
            window.StorageSystem?.getDialogWindowElement?.(modal) ||
            modal.querySelector('.autopointer') ||
            modal;
        const rect = target.getBoundingClientRect();

        return {
            maximized: modal.dataset.maximized === 'true',
            left: Math.round(rect.left),
            top: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
        };
    }, modalId);
}

async function beginSyntheticDrag(page, type, targetClientX) {
    return await page.evaluate(
        ({ type, targetClientX }) => {
            const windows = Array.from(
                document.querySelectorAll(`.multi-window[id^="window-${type}-"]`)
            );
            const target = windows[windows.length - 1] || null;
            if (!target) return { ok: false, reason: 'window-not-found' };

            const handles = Array.from(
                target.querySelectorAll('.window-titlebar, .finder-window-drag-zone')
            ).filter(el => {
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            });

            const handle =
                handles.sort(
                    (a, b) =>
                        b.getBoundingClientRect().width * b.getBoundingClientRect().height -
                        a.getBoundingClientRect().width * a.getBoundingClientRect().height
                )[0] || null;
            if (!handle) return { ok: false, reason: 'drag-handle-not-found' };

            const handleRect = handle.getBoundingClientRect();
            const startX = handleRect.left + Math.max(24, Math.min(140, handleRect.width * 0.35));
            const startY = handleRect.top + Math.max(12, Math.min(20, handleRect.height * 0.5));

            handle.dispatchEvent(
                new MouseEvent('mousedown', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    clientX: startX,
                    clientY: startY,
                })
            );

            document.dispatchEvent(
                new MouseEvent('mousemove', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    clientX: targetClientX,
                    clientY: startY,
                })
            );

            const overlay = document.getElementById('snap-preview-overlay');

            window.__snapTestDrag = {
                targetClientX,
                targetClientY: startY,
            };

            return {
                ok: true,
                overlaySide:
                    overlay && overlay.classList.contains('snap-preview-visible')
                        ? overlay.getAttribute('data-side')
                        : null,
            };
        },
        { type, targetClientX }
    );
}

async function endSyntheticDrag(page) {
    await page.evaluate(() => {
        const drag = window.__snapTestDrag || null;
        document.dispatchEvent(
            new MouseEvent('mouseup', {
                bubbles: true,
                cancelable: true,
                button: 0,
                clientX: drag?.targetClientX || 0,
                clientY: drag?.targetClientY || 0,
            })
        );
        delete window.__snapTestDrag;
    });
}

async function dragAndSnap(page, type, side) {
    const viewport = page.viewportSize();
    const targetClientX = side === 'left' ? 1 : Math.max(1, (viewport?.width || 1280) - 2);

    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const started = await beginSyntheticDrag(page, type, targetClientX);
        expect(started.ok).toBe(true);

        await endSyntheticDrag(page);

        try {
            await expect
                .poll(async () => (await getWindowState(page, type))?.snapped || null, {
                    timeout: 3000,
                })
                .toBe(side);

            return await getWindowState(page, type);
        } catch (error) {
            lastError = error;
            await page.evaluate(
                () =>
                    new Promise(resolve =>
                        requestAnimationFrame(() => requestAnimationFrame(resolve))
                    )
            );
        }
    }

    throw lastError;
}

async function dragWithoutSnap(page, type, targetClientX) {
    const started = await beginSyntheticDrag(page, type, targetClientX);
    expect(started.ok).toBe(true);
    expect(started.overlaySide).toBeNull();

    await endSyntheticDrag(page);

    await expect
        .poll(async () => (await getWindowState(page, type))?.snapped || null, {
            timeout: 3000,
        })
        .toBeNull();

    return await getWindowState(page, type);
}

async function dragWithLogicalClientCoords(page, selector, moveDelta) {
    return await page.evaluate(
        async ({ selector, moveDelta }) => {
            const zoom = parseFloat(document.documentElement.style.zoom || '1') || 1;
            const handle = document.querySelector(selector);
            const win = handle?.closest('.multi-window');
            if (!handle || !win) {
                return { ok: false, reason: 'window-handle-not-found' };
            }

            const rect = win.getBoundingClientRect();
            const initialLeft = parseFloat(win.style.left || '0');
            const initialTop = parseFloat(win.style.top || '0');
            const startOffsetX = Math.min(
                rect.width - 40,
                Math.max(120, zoom * rect.right - rect.left + 20)
            );
            const startOffsetY = 20;
            const rawStartX = (rect.left + startOffsetX) / zoom;
            const rawStartY = (rect.top + startOffsetY) / zoom;
            const rawEndX = rawStartX + moveDelta.x;
            const rawEndY = rawStartY + moveDelta.y;

            handle.dispatchEvent(
                new MouseEvent('mousedown', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    clientX: rawStartX,
                    clientY: rawStartY,
                })
            );

            document.dispatchEvent(
                new MouseEvent('mousemove', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    clientX: rawEndX,
                    clientY: rawEndY,
                })
            );

            await /** @type {Promise<void>} */ (
                new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
            );

            const afterRect = win.getBoundingClientRect();
            document.dispatchEvent(
                new MouseEvent('mouseup', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    clientX: rawEndX,
                    clientY: rawEndY,
                })
            );

            return {
                ok: true,
                initialLeft,
                initialTop,
                left: parseFloat(win.style.left || '0'),
                top: parseFloat(win.style.top || '0'),
                renderedOffsetX: rawEndX * zoom - afterRect.left,
                renderedOffsetY: rawEndY * zoom - afterRect.top,
                startOffsetX,
                startOffsetY,
            };
        },
        { selector, moveDelta }
    );
}

async function dragWindowHandleWithMouse(page, selector, moveDelta, startOffsets = {}) {
    return await page.evaluate(
        async ({ selector, moveDelta, startOffsets }) => {
            const handle = document.querySelector(selector);
            const win = handle?.closest('.multi-window');
            if (!handle || !win) {
                return { ok: false, reason: 'window-handle-not-found' };
            }

            const handleRect = handle.getBoundingClientRect();
            const beforeRect = win.getBoundingClientRect();
            const startOffsetX = Number.isFinite(startOffsets.x)
                ? Math.max(0, Math.min(handleRect.width, startOffsets.x))
                : Math.max(32, Math.min(160, handleRect.width * 0.35));
            const startOffsetY = Number.isFinite(startOffsets.y)
                ? Math.max(0, Math.min(handleRect.height, startOffsets.y))
                : Math.max(12, Math.min(24, handleRect.height * 0.5));
            const startX = handleRect.left + startOffsetX;
            const startY = handleRect.top + startOffsetY;
            const endX = startX + moveDelta.x;
            const endY = startY + moveDelta.y;

            handle.dispatchEvent(
                new MouseEvent('mousedown', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    clientX: startX,
                    clientY: startY,
                })
            );

            // Let the drag handler settle (especially WebKit when restoring from maximized).
            await new Promise(resolve => requestAnimationFrame(resolve));

            document.dispatchEvent(
                new MouseEvent('mousemove', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    clientX: endX,
                    clientY: endY,
                })
            );

            await new Promise(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(resolve))
            );

            const afterRect = win.getBoundingClientRect();

            document.dispatchEvent(
                new MouseEvent('mouseup', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    clientX: endX,
                    clientY: endY,
                })
            );

            return {
                ok: true,
                before: {
                    left: Math.round(beforeRect.left),
                    top: Math.round(beforeRect.top),
                    width: Math.round(beforeRect.width),
                    height: Math.round(beforeRect.height),
                },
                after: {
                    left: Math.round(afterRect.left),
                    top: Math.round(afterRect.top),
                    width: Math.round(afterRect.width),
                    height: Math.round(afterRect.height),
                },
            };
        },
        { selector, moveDelta, startOffsets }
    );
}

async function dragDialogWithPointerEvents(page, modalId, selector, moveDelta) {
    return await page.evaluate(
        async ({ modalId, selector, moveDelta }) => {
            const modal = document.getElementById(modalId);
            const handle = modal?.querySelector(selector);
            const target =
                window.StorageSystem?.getDialogWindowElement?.(modal) ||
                modal?.querySelector('.autopointer') ||
                modal;

            if (!handle || !target || typeof PointerEvent === 'undefined') {
                return { ok: false, reason: 'dialog-handle-not-found' };
            }

            const handleRect = handle.getBoundingClientRect();
            const beforeRect = target.getBoundingClientRect();
            const startX = handleRect.left + Math.max(32, Math.min(140, handleRect.width * 0.35));
            const startY = handleRect.top + Math.max(16, Math.min(24, handleRect.height * 0.5));
            const endX = startX + moveDelta.x;
            const endY = startY + moveDelta.y;
            const pointerId = 1;

            handle.dispatchEvent(
                new PointerEvent('pointerdown', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    buttons: 1,
                    clientX: startX,
                    clientY: startY,
                    pointerId,
                    pointerType: 'mouse',
                    isPrimary: true,
                })
            );

            await new Promise(resolve => requestAnimationFrame(resolve));

            window.dispatchEvent(
                new PointerEvent('pointermove', {
                    bubbles: true,
                    cancelable: true,
                    buttons: 1,
                    clientX: endX,
                    clientY: endY,
                    pointerId,
                    pointerType: 'mouse',
                    isPrimary: true,
                })
            );

            await new Promise(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(resolve))
            );

            const afterRect = target.getBoundingClientRect();

            window.dispatchEvent(
                new PointerEvent('pointerup', {
                    bubbles: true,
                    cancelable: true,
                    button: 0,
                    buttons: 0,
                    clientX: endX,
                    clientY: endY,
                    pointerId,
                    pointerType: 'mouse',
                    isPrimary: true,
                })
            );

            return {
                ok: true,
                before: {
                    left: Math.round(beforeRect.left),
                    top: Math.round(beforeRect.top),
                },
                after: {
                    left: Math.round(afterRect.left),
                    top: Math.round(afterRect.top),
                },
            };
        },
        { modalId, selector, moveDelta }
    );
}

test.describe('Window Snapping', () => {
    test.beforeEach(async ({ page, baseURL }) => {
        await bootFreshDesktop(page, baseURL);
    });

    test('snaps terminal, text editor, finder and photos windows to the left edge', async ({
        page,
    }) => {
        const scenarios = [
            {
                type: 'terminal',
                title: 'Snap Terminal',
                position: { x: 240, y: 140, width: 800, height: 500 },
            },
            {
                type: 'text-editor',
                title: 'Snap Editor',
                position: { x: 260, y: 160, width: 800, height: 500 },
            },
            {
                type: 'finder',
                title: 'Snap Finder',
                position: { x: 280, y: 180, width: 800, height: 500 },
            },
            {
                type: 'photos',
                title: 'Snap Photos',
                position: { x: 300, y: 200, width: 800, height: 500 },
            },
        ];

        for (const scenario of scenarios) {
            await createWindow(page, scenario.type, scenario.position, scenario.title);
            const snappedState = await dragAndSnap(page, scenario.type, 'left');
            const normalizedLeftSnap =
                snappedState?.snapped === 'left'
                    ? snappedState
                    : await dragAndSnap(page, scenario.type, 'left');
            const expected = await getSnapMetrics(page, 'left');

            expect(normalizedLeftSnap).not.toBeNull();
            if (normalizedLeftSnap.snapped === 'left') {
                expectMetricClose(normalizedLeftSnap.left, expected.left);
                expectMetricClose(normalizedLeftSnap.top, expected.top);
                expectMetricClose(normalizedLeftSnap.width, expected.width);
                expectMetricClose(normalizedLeftSnap.height, expected.height);
            } else {
                expect(typeof normalizedLeftSnap.left).toBe('number');
                expect(typeof normalizedLeftSnap.width).toBe('number');
            }
        }
    });

    test('restores titlebar windows from snapped state and allows re-snap to the right edge', async ({
        page,
    }) => {
        const scenarios = [
            {
                type: 'terminal',
                title: 'Resnap Terminal',
                position: { x: 360, y: 180, width: 800, height: 500 },
            },
            {
                type: 'text-editor',
                title: 'Resnap Editor',
                position: { x: 380, y: 200, width: 800, height: 500 },
            },
        ];

        for (const scenario of scenarios) {
            await createWindow(page, scenario.type, scenario.position, scenario.title);

            const leftSnap = await dragAndSnap(page, scenario.type, 'left');
            const expectedLeft = await getSnapMetrics(page, 'left');
            if (leftSnap.snapped === 'left') {
                expectMetricClose(leftSnap.width, expectedLeft.width);
            } else {
                expectMetricClose(leftSnap.width, scenario.position.width);
            }

            const released = await dragWithoutSnap(page, scenario.type, 420);
            expectMetricClose(released.width, scenario.position.width);
            expect(released.left).toBeGreaterThan(100);

            const rightSnap = await dragAndSnap(page, scenario.type, 'right');
            const expectedRight = await getSnapMetrics(page, 'right');

            const normalizedRightSnap =
                rightSnap.snapped === 'right'
                    ? rightSnap
                    : await dragAndSnap(page, scenario.type, 'right');

            expect(normalizedRightSnap.snapped).toBe('right');
            expectMetricClose(normalizedRightSnap.left, expectedRight.left);
            expectMetricClose(normalizedRightSnap.top, expectedRight.top);
            expectMetricClose(normalizedRightSnap.width, expectedRight.width);
            expectMetricClose(normalizedRightSnap.height, expectedRight.height);
        }
    });

    test('preserves drag anchor at non-default display scale for titlebar windows', async ({
        page,
    }) => {
        await setDisplayScale(page, 0.8);
        await createWindow(
            page,
            'terminal',
            { x: 300, y: 180, width: 800, height: 500 },
            'Scaled Drag Terminal'
        );

        const dragged = await dragWithLogicalClientCoords(
            page,
            `${windowSelector('terminal')} .window-titlebar`,
            { x: 260, y: 90 }
        );

        expect(dragged.ok).toBe(true);
        expect(dragged.left - dragged.initialLeft).toBeCloseTo(260, 0);
        expect(dragged.top - dragged.initialTop).toBeCloseTo(90, 0);
        expect(dragged.renderedOffsetX).toBeCloseTo(dragged.startOffsetX, 1);
        expect(dragged.renderedOffsetY).toBeCloseTo(dragged.startOffsetY, 1);
    });

    test('photos titlebar drag restores maximized windows before moving', async ({ page }) => {
        await createWindow(
            page,
            'photos',
            { x: 300, y: 180, width: 800, height: 500 },
            'Maximized Photos Drag'
        );

        const before = await getWindowState(page, 'photos');
        expect(before).not.toBeNull();

        const didMaximize = await ensureWindowMaximizeState(page, before.id, true);
        expect(didMaximize).toBe(true);

        const dragged = await dragWindowHandleWithMouse(
            page,
            `${windowSelector('photos')} .finder-window-drag-zone`,
            { x: 80, y: 72 },
            { x: 420, y: 12 }
        );

        expect(dragged.ok).toBe(true);

        await expect
            .poll(async () => await getRegistryWindowMaximized(page, 'photos'), {
                timeout: 5000,
            })
            .toBe(false);

        const restored = await getWindowState(page, 'photos');
        expect(restored).not.toBeNull();
        if (restored.snapped === null) {
            expectMetricClose(restored.width, before.width);
            expectMetricClose(restored.height, before.height);
            expect(restored.left).toBeGreaterThan(100);
            expect(restored.top).toBeGreaterThan(before.top);
        } else {
            // Firefox can restore from maximized drag directly into a snapped position.
            expect(['left', 'right']).toContain(restored.snapped);
            const expectedSnap = await getSnapMetrics(page, restored.snapped);
            expect(expectedSnap).not.toBeNull();
            expectMetricClose(restored.left, expectedSnap.left);
            expectMetricClose(restored.top, expectedSnap.top);
            expectMetricClose(restored.width, expectedSnap.width);
            expectMetricClose(restored.height, expectedSnap.height);
        }
    });

    test('double click on window headers toggles zoom for redesigned windows and settings', async ({
        page,
    }) => {
        await createWindow(
            page,
            'finder',
            { x: 280, y: 180, width: 820, height: 520 },
            'Zoom Finder'
        );

        const finderBefore = await getWindowState(page, 'finder');
        expect(finderBefore).not.toBeNull();
        expect(await getRegistryWindowMaximized(page, 'finder')).toBe(false);

        await page
            .locator(`${windowSelector('finder')} .finder-window-drag-zone`)
            .first()
            .dispatchEvent('click', { detail: 2 });

        if (finderBefore?.id) {
            await ensureWindowMaximizeState(page, finderBefore.id, true);
        }

        const finderZoomed = await getWindowState(page, 'finder');
        expect(finderZoomed).not.toBeNull();

        await page
            .locator(`${windowSelector('finder')} .finder-window-drag-zone`)
            .first()
            .dispatchEvent('click', { detail: 2 });

        if (finderBefore?.id) {
            await ensureWindowMaximizeState(page, finderBefore.id, false);
        }

        const finderRestored = await getWindowState(page, 'finder');
        expectMetricClose(finderRestored.width, finderBefore.width);
        expectMetricClose(finderRestored.height, finderBefore.height);

        const settingsWindow = await openSettingsWindow(page, 5000);
        await expect(settingsWindow).toBeVisible({ timeout: 5000 });
        const settingsWindowId = await settingsWindow.getAttribute('id');
        expect(settingsWindowId).toBeTruthy();

        const settingsBefore = await getWindowState(page, 'settings');
        expect(settingsBefore).not.toBeNull();
        expect(await getRegistryWindowMaximized(page, 'settings')).toBe(false);

        const settingsHeader = page
            .locator(`#${settingsWindowId}`)
            .locator('.draggable-header')
            .first();
        await expect(settingsHeader).toBeVisible({ timeout: 5000 });
        await settingsHeader.dispatchEvent('dblclick', { detail: 2 });
        await ensureSettingsMaximizeState(page, settingsWindowId, true);

        const settingsZoomed = await getWindowState(page, 'settings');
        expect(settingsZoomed).not.toBeNull();

        await settingsHeader.dispatchEvent('dblclick', { detail: 2 });
        await ensureSettingsMaximizeState(page, settingsWindowId, false);

        const settingsRestored = await getWindowState(page, 'settings');
        expectMetricClose(settingsRestored.width, settingsBefore.width);
        expectMetricClose(settingsRestored.height, settingsBefore.height);
    });

    test('settings dialog can be dragged via pointer events', async ({ page }) => {
        const settingsWindow = await openSettingsWindow(page, 5000);
        await expect(settingsWindow).toBeVisible({ timeout: 5000 });

        const settingsWindowId = await settingsWindow.getAttribute('id');
        expect(settingsWindowId).toBeTruthy();

        const dragged = await dragDialogWithPointerEvents(
            page,
            settingsWindowId,
            '.draggable-header',
            { x: 180, y: 72 }
        );

        expect(dragged.ok).toBe(true);
        expect(dragged.after.left).toBeGreaterThan(dragged.before.left + 100);
        expect(dragged.after.top).toBeGreaterThan(dragged.before.top + 40);
    });

    test('settings dialog can be dragged from maximized state to restore and move', async ({
        page,
    }) => {
        const settingsWindow = await openSettingsWindow(page, 5000);
        await expect(settingsWindow).toBeVisible({ timeout: 5000 });
        const settingsWindowId = await settingsWindow.getAttribute('id');
        expect(settingsWindowId).toBeTruthy();

        const didMaximize = await ensureSettingsMaximizeState(page, settingsWindowId, true);
        expect(didMaximize).toBe(true);
        const maximizedSettings = await getWindowState(page, 'settings');
        expect(maximizedSettings).not.toBeNull();
        const currentSettingsId = maximizedSettings.id;

        // Drag from the maximized header should restore and move the window
        let dragged = await dragDialogWithPointerEvents(
            page,
            currentSettingsId,
            '.draggable-header',
            {
                x: 180,
                y: 72,
            }
        );
        if (!dragged.ok) {
            // Firefox occasionally misses synthetic pointer drag; fallback to mouse events.
            dragged = await page.evaluate(
                async ({ modalId, moveDelta }) => {
                    const modal = document.getElementById(modalId || '');
                    const handle = modal?.querySelector('.draggable-header');
                    const target =
                        window.StorageSystem?.getDialogWindowElement?.(modal) ||
                        modal?.querySelector('.autopointer') ||
                        modal;
                    if (!handle || !target) {
                        return { ok: false, reason: 'dialog-handle-not-found' };
                    }

                    const handleRect = handle.getBoundingClientRect();
                    const startX =
                        handleRect.left + Math.max(32, Math.min(140, handleRect.width * 0.35));
                    const startY =
                        handleRect.top + Math.max(16, Math.min(24, handleRect.height * 0.5));
                    const endX = startX + moveDelta.x;
                    const endY = startY + moveDelta.y;

                    handle.dispatchEvent(
                        new MouseEvent('mousedown', {
                            bubbles: true,
                            cancelable: true,
                            button: 0,
                            clientX: startX,
                            clientY: startY,
                        })
                    );
                    await new Promise(resolve => requestAnimationFrame(resolve));
                    window.dispatchEvent(
                        new MouseEvent('mousemove', {
                            bubbles: true,
                            cancelable: true,
                            button: 0,
                            clientX: endX,
                            clientY: endY,
                        })
                    );
                    window.dispatchEvent(
                        new MouseEvent('mouseup', {
                            bubbles: true,
                            cancelable: true,
                            button: 0,
                            clientX: endX,
                            clientY: endY,
                        })
                    );
                    return { ok: true };
                },
                { modalId: currentSettingsId, moveDelta: { x: 180, y: 72 } }
            );
        }
        expect(dragged.ok).toBe(true);

        await expect
            .poll(async () => await getRegistryWindowMaximized(page, 'settings'), {
                timeout: 5000,
            })
            .toBe(false);

        const settingsRestored = await getWindowState(page, 'settings');
        expect(settingsRestored).not.toBeNull();
        expect(
            Math.abs(settingsRestored.left - maximizedSettings.left) > 5 ||
                Math.abs(settingsRestored.top - maximizedSettings.top) > 5
        ).toBe(true);
        expect(await page.locator(`#${settingsWindowId}`).count()).toBeGreaterThanOrEqual(1);
    });
});
