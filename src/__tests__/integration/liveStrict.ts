/**
 * Fail-loud switch for explicitly selected live suites.
 *
 * `scripts/live/run.mjs` sets `JUSTYBASE_LIVE_STRICT=1`. In that mode a suite
 * whose environment is missing throws instead of calling `describe.skip`, so a
 * selected live run can never finish green without touching a database.
 *
 * A plain `jest --config jest.live.config.js` run without the flag keeps the
 * historical skip behaviour for exploratory filtering.
 */
export function isLiveStrict(): boolean {
    return process.env.JUSTYBASE_LIVE_STRICT === '1';
}

/**
 * Boolean live opt-ins accept the same values as `scripts/live/lib.mjs`
 * (`1`, `true`, `yes`, `on`). Keeping both sides identical prevents the runner
 * from treating a suite as configured while the suite itself skips.
 */
export function isLiveOptInEnabled(name: string): boolean {
    return ['1', 'true', 'yes', 'on'].includes(
        String(process.env[name] ?? '').trim().toLowerCase(),
    );
}

export function failLiveConfiguration(suiteName: string, detail: string): never {
    throw new Error(
        `[live] ${suiteName} was selected but ${detail}. `
        + 'Complete the environment or rerun the live runner with --allow-missing.',
    );
}
