import { test, expect, type Page } from '@playwright/test';

function trackElkRequests(page: Page): { urls: string[]; statuses: number[] } {
    const urls: string[] = [];
    const statuses: number[] = [];
    page.on('request', request => {
        if (request.url().includes('elk.bundled.js')) urls.push(request.url());
    });
    page.on('response', response => {
        if (response.url().includes('elk.bundled.js')) statuses.push(response.status());
    });
    return { urls, statuses };
}

test.describe('Import Wizard webview', () => {
    test('renders root container', async ({ page }) => {
        await page.goto('/test-harness/import-wizard.html');
        await expect(page.locator('#app')).toBeVisible();
        await expect(page.locator('#app')).not.toBeEmpty();
    });

    test('puts the destination table at the top of the review', async ({ page }) => {
        await page.goto('/test-harness/import-wizard.html');
        await expect(page.locator('.import-target-name')).toHaveText('JUST_DATA.ADMIN.QUERY_RESULTS_20261024_6031');
        await expect(page.locator('.import-target-label')).toHaveText('Import target');
        await expect(page.locator('.import-mapping .import-map-row')).toHaveCount(7);
    });

    test('does not render the redundant workflow stepper', async ({ page }) => {
        await page.goto('/test-harness/import-wizard.html');
        await expect(page.locator('.import-steps')).toHaveCount(0);
        await expect(page.getByRole('heading', { name: 'Import data' })).toBeVisible();
        await expect(page.locator('.import-target-name')).toBeVisible();
    });

    test('keeps secondary details collapsed and reveals destination fields on demand', async ({ page }) => {
        await page.goto('/test-harness/import-wizard.html');
        const sqlDetails = page.locator('details[data-details-key="sql"]');
        await expect(sqlDetails).not.toHaveAttribute('open', '');
        await expect(page.locator('#target-table-name')).toBeHidden();

        await page.locator('#toggle-target-editor').click();
        await expect(page.locator('#target-table-name')).toBeVisible();
        await expect(page.locator('#target-table-name')).toHaveValue('QUERY_RESULTS_20261024_6031');

        await sqlDetails.locator('summary').click();
        await expect(sqlDetails).toHaveAttribute('open', '');
        await expect(sqlDetails.locator('.sql-card')).toHaveCount(2);
    });

    test('keeps the spinner element alive across progress updates', async ({ page }) => {
        await page.goto('/test-harness/import-wizard.html');
        await page.waitForSelector('.import-target-name');
        await page.evaluate(() => {
            (window as unknown as { __showImportProgress: () => void }).__showImportProgress();
        });

        const spinner = page.locator('.progress-spinner');
        const spinnerHandle = await spinner.elementHandle();
        expect(spinnerHandle).not.toBeNull();

        await page.evaluate(() => {
            (window as unknown as { __updateImportProgress: () => void }).__updateImportProgress();
        });

        await expect(page.locator('.execution-progress-percent')).toHaveText('64%');
        expect(await spinnerHandle?.evaluate(element => element.isConnected)).toBe(true);
    });

    test('shows transfer metrics and database load status on separate lines', async ({ page }) => {
        await page.goto('/test-harness/import-wizard.html');
        await page.waitForSelector('.import-target-name');
        await page.evaluate(() => {
            (window as unknown as { __showImportProgress: () => void }).__showImportProgress();
        });

        const lines = page.locator('.execution-progress .progress-detail-line');
        await expect(lines).toHaveCount(2);
        await expect(lines.nth(0)).toContainText('248,412 / 776,286 rows');
        await expect(lines.nth(0)).toContainText('10.0 MB / 12.0 MB read');
        await expect(lines.nth(1)).toContainText('Plan 46');
        await expect(lines.nth(1)).toContainText('173,226 inserted');
    });

    test('renders catalog target mapping with required and default badges', async ({ page }) => {
        await page.goto('/test-harness/import-wizard.html');
        await page.waitForSelector('.import-target-name');
        await page.evaluate(() => {
            (window as unknown as { __showExistingTableMapping: () => void }).__showExistingTableMapping();
        });

        await expect(page.locator('.import-existing-target-panel')).toBeVisible();
        await expect(page.locator('.import-existing-map-row')).toHaveCount(7);
        await expect(page.locator('.import-mapping-count')).toHaveText('3 of 7 mapped');
        await expect(page.locator('.import-existing-target-head')).toContainText('4 target columns · 3 mapped');
        await expect(page.locator('.import-existing-target-error')).toContainText('Required Note');
        await expect(page.locator('#execute-import')).toBeDisabled();

        const productKey = page.locator('select[data-source-index="0"]');
        await expect(productKey).toHaveValue('Product Key');
        await expect(productKey.locator('option[value="Product Key"]')).toContainText('required');
        await expect(productKey.locator('option[value="Unit Cost"]')).toContainText('default');
        await expect(page.locator('select[data-source-index="1"]')).toHaveValue('');
    });

    test('allows sample validation errors only when invalid rows are skipped', async ({ page }) => {
        await page.goto('/test-harness/import-wizard.html');
        await page.waitForSelector('.import-target-name');

        await page.evaluate(() => {
            (window as unknown as { __showExistingTableMapping: (options?: unknown) => void })
                .__showExistingTableMapping({ mapRequiredNote: true, hasValidationErrors: true });
        });
        await expect(page.locator('.import-existing-target-error')).toHaveCount(0);
        await expect(page.locator('#execute-import')).toBeDisabled();

        await page.evaluate(() => {
            (window as unknown as { __showExistingTableMapping: (options?: unknown) => void })
                .__showExistingTableMapping({
                    mapRequiredNote: true,
                    hasValidationErrors: true,
                    invalidRowMode: 'skip',
                });
        });
        await expect(page.locator('#invalid-row-mode')).toHaveValue('skip');
        await expect(page.locator('#execute-import')).toBeEnabled();
    });

    test('posts mapping, invalid-row, and reload messages to the host', async ({ page }) => {
        await page.goto('/test-harness/import-wizard.html');
        await page.waitForSelector('.import-target-name');
        await page.evaluate(() => {
            (window as unknown as { __showExistingTableMapping: () => void }).__showExistingTableMapping();
        });
        await expect(page.locator('.import-existing-map-row')).toHaveCount(7);

        await page.locator('select[data-source-index="0"]').selectOption('');
        await page.locator('#invalid-row-mode').selectOption('skip');
        await page.locator('#reload-target-columns').click();

        const messages = await page.evaluate(
            () => (window as unknown as { __postedMessages: unknown[] }).__postedMessages,
        );
        expect(messages).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'mapColumnToTarget', sourceIndex: 0 }),
            expect.objectContaining({ type: 'setInvalidRowMode', mode: 'skip' }),
            expect.objectContaining({ type: 'reloadTargetColumns' }),
        ]));
    });
});

test.describe('Table Designer webview', () => {
    test('renders designer header and table name input', async ({ page }) => {
        await page.goto('/test-harness/table-designer.html');
        await expect(page.getByRole('heading', { name: 'Visual Table Designer' })).toBeVisible();
        await expect(page.locator('#tableName')).toHaveValue('TEST_TABLE');
        await expect(page.locator('#targetDisplay')).toContainText('JUST_DATA');
    });

    test('add column button is present', async ({ page }) => {
        await page.goto('/test-harness/table-designer.html');
        await expect(page.locator('#addColumnBtn')).toBeVisible();
    });

    test('keeps generated DDL functional after editing the design', async ({ page }) => {
        await page.goto('/test-harness/table-designer.html');

        await page.locator('#tableName').fill('ORDERS');
        await page.locator('#ifNotExists').check();
        await page.locator('#organizeColumns').fill('ID');
        await page.locator('#addColumnBtn').click();

        await expect(page.locator('#ddlPreview')).toHaveValue(
            /CREATE TABLE IF NOT EXISTS JUST_DATA\.ADMIN\.ORDERS[\s\S]*DISTRIBUTE ON RANDOM[\s\S]*ORGANIZE ON \("ID"\);/u,
        );
        await expect(page.locator('#columnsBody tr')).toHaveCount(2);
        await expect(page.locator('#ddlPreview')).toHaveValue(/COLUMN_2 VARCHAR\(255\)/u);
    });
});

test.describe('Visual Query Builder webview', () => {
    test('renders the React Flow builder and schema select', async ({ page }) => {
        await page.goto('/test-harness/visual-query-builder.html');
        await expect(page.locator('#visual-query-builder-root')).toBeVisible();
        await expect(page.getByText('VISUAL QUERY BUILDER')).toBeVisible();
        await expect(page.locator('#vqb-schema')).toBeVisible();
    });

    test('source palette lists schema sources', async ({ page }) => {
        await page.goto('/test-harness/visual-query-builder.html');
        await expect(page.locator('[aria-label="Sources"]')).toContainText('DIM_ACCOUNT');
    });

    test('auto arrange loads ELK on demand and lays out a placed source', async ({ page }) => {
        const elk = trackElkRequests(page);
        await page.goto('/test-harness/visual-query-builder.html');
        const source = page.locator('[aria-label="Sources"]').getByRole('button', { name: /DIM_ACCOUNT/ });
        await source.dblclick();
        await expect(page.getByText('1 on canvas')).toBeVisible();
        expect(elk.urls).toHaveLength(0);

        await page.getByRole('button', { name: /Auto arrange/ }).click();
        await expect(page.getByText('Sources arranged')).toBeVisible();
        expect(elk.urls).toHaveLength(1);
        expect(elk.statuses).toEqual([200]);
    });
});

test.describe('ERD diagram webview', () => {
    test('auto arrange loads ELK on demand and repositions a table', async ({ page }) => {
        const elk = trackElkRequests(page);
        await page.goto('/test-harness/erd-diagram.html');
        const node = page.locator('.react-flow__node').first();
        await expect(node).toBeVisible();
        const before = await node.evaluate(element => (element as HTMLElement).style.transform);
        expect(elk.urls).toHaveLength(0);

        await page.getByRole('button', { name: /Auto arrange/ }).click();

        await expect.poll(() => elk.statuses.length).toBe(1);
        expect(elk.statuses).toEqual([200]);
        await expect.poll(() => node.evaluate(element => (element as HTMLElement).style.transform)).not.toBe(before);
    });
});

test.describe('ETL diagram webview', () => {
    test('auto arrange loads ELK on demand and repositions a task', async ({ page }) => {
        const elk = trackElkRequests(page);
        await page.goto('/test-harness/etl-diagram.html');
        const node = page.locator('.react-flow__node').first();
        await expect(node).toBeVisible();
        const before = await node.evaluate(element => (element as HTMLElement).style.transform);
        expect(elk.urls).toHaveLength(0);

        await page.getByRole('button', { name: /Auto arrange/ }).click();

        await expect.poll(() => elk.statuses.length).toBe(1);
        expect(elk.statuses).toEqual([200]);
        await expect.poll(() => node.evaluate(element => (element as HTMLElement).style.transform)).not.toBe(before);
    });
});
