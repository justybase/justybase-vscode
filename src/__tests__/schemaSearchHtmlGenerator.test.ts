import { SchemaSearchHtmlGenerator } from '../views/schemaSearchHtmlGenerator';

describe('SchemaSearchHtmlGenerator', () => {
    it('should include escapeHtml helper for dynamic content rendering', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('function escapeHtml(value)');
        expect(html).toContain("replace(/&/g, '&amp;')");
    });

    it('should avoid shadowing the native window.postMessage bridge', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('function postToHost(message)');
        expect(html).not.toContain('function postMessage(message)');
    });

    it('should use escaped placeholders in dynamic innerHTML templates', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('${escapeHtml(type)}');
        expect(html).toContain('${safeName}');
        expect(html).toContain('safeDescription');
    });

    it('should offer only the single compact list layout (no layout switcher)', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).not.toContain('id="layoutSelect"');
        expect(html).not.toContain('Standard List');
        expect(html).not.toContain('Compact Grid');
        expect(html).not.toContain('renderCompactResults');
        expect(html).not.toContain('state.layout');
        expect(html).toContain('function renderStandardResults(results, container)');
        expect(html).toContain('renderStandardResults(results, inner);');
    });

    it('should format qualified paths as database then schema', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('function formatQualifiedPath(item)');
        expect(html).toContain("return db + '.' + schema");
        expect(html).toContain('formatQualifiedPath(item)');
        expect(html).not.toContain('${safeSchema}.${safeDatabase}');
    });

    it('should use explicit empty states and preserve partial results on cancel', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('function showInitialEmptyState()');
        expect(html).toContain('function showNoResultsEmptyState()');
        expect(html).toContain('Search cancelled — ');
        expect(html).toContain('if (allResults.length > 0)');
    });

    it('should validate minimum search term length before posting to host', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('term.length < 2');
        expect(html).toContain('Search term must be at least 2 characters.');
    });

    it('should support keyboard navigation on standard list rows', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('function attachResultRowKeyboard(row, item)');
        expect(html).toContain("e.key === 'Enter'");
        expect(html).toContain("e.key === ' '");
        expect(html).toContain('navigateToItem(item)');
        expect(html).not.toContain('requestPreview');
        expect(html).toContain('role="listbox"');
        expect(html).toContain("setAttribute('role', 'option')");
    });

    it('should order result groups tables, views, columns, then other types', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('function compareObjectTypesByPriority(typeA, typeB)');
        expect(html).toContain("if (category === 'table') return 1");
        expect(html).toContain("if (category === 'view') return 2");
        expect(html).toContain("if (category === 'column') return 3");
        expect(html).toContain('Object.keys(groups).sort(compareObjectTypesByPriority)');
    });

    it('should theme facet and option dropdowns with VS Code variables', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('color-scheme: light dark');
        expect(html).toContain('var(--vscode-dropdown-background, var(--vscode-input-background))');
        expect(html).toContain('.facet-row select');
        expect(html).toContain('select option');
    });

    it('should compute facets from merged results and support recent objects', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('function collectFacetsFromResults(results)');
        expect(html).toContain("type: 'requestRecents'");
        expect(html).toContain("case 'recents':");
        expect(html).toContain('recentResults');
    });

    it('should render standard results as single-line tree-like rows without card groups', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        // No boxed cards / shadows around type groups (Schema tree look).
        expect(html).not.toContain('box-shadow: 0 1px 2px');
        expect(html).not.toContain('border-radius: 6px');
        // One-line rows aligned under the group icon, like a VS Code tree indent.
        expect(html).toContain('padding: 1px 8px 1px 22px;');
        expect(html).toContain('<span class="result-meta">${metaHtml}</span>');
        expect(html).toContain("'<span class=\"result-badges\">'");
        expect(html).toContain('class="result-badges"');
        // Snippets stay on one truncated line instead of wrapping.
        expect(html).toContain('.snippet-line {');
        expect(html).toContain('text-overflow: ellipsis;');
    });

    it('should keep result names readable and avoid duplicated meta badges', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        // Name wins over meta when the panel is narrow; meta truncates first.
        expect(html).toContain('max-width: 60%;');
        // Recent/Cached state is shown once (right badge), not repeated in meta.
        expect(html).toContain("item.DESCRIPTION !== 'Recent object'");
        expect(html).toContain("item.MATCH_TYPE !== 'RECENT'");
        // Meta text follows the editor font size instead of a fixed tiny size.
        expect(html).toContain('calc(var(--vscode-font-size) - 1px)');
        // Quoted catalog identifiers are displayed without SQL quotes.
        expect(html).toContain('function displayIdentifier(value)');
        expect(html).toContain('displayIdentifier(item.DATABASE)');
    });

    it('should use a compact self-describing control cluster without text labels', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        // Selects describe themselves; no wasted Mode:/Layout:/Type: labels.
        expect(html).toContain('aria-label="Search mode"');
        expect(html).not.toContain('aria-label="Layout"');
        expect(html).toContain('data-all-label="Type"');
        expect(html).toContain('<option value="">Type: All</option>');
        expect(html).toContain('<option value="">Schema: All</option>');
        expect(html).toContain('<option value="">Match: All</option>');
        expect(html).toContain("allLabel + ': All'");
        // Right-side controls stay grouped as one cluster (no orphan button line).
        expect(html).toContain('class="controls-cluster"');
        expect(html).toContain('.controls-cluster {');
        // Case/Word/Regex are VS Code Find-style icon toggles, ids preserved.
        expect(html).toContain('class="toggle-check"');
        expect(html).toContain('id="caseSensitiveToggle"');
        expect(html).toContain('id="wholeWordToggle"');
        expect(html).toContain('id="regexToggle"');
        expect(html).toContain(':has(input:checked)');
        // Monochrome SVG icon buttons instead of emoji.
        expect(html).toContain('id="exportXlsbBtn" class="icon-btn"');
        expect(html).toContain('id="settingsToggleBtn" class="icon-btn"');
        expect(html).not.toContain('📥');
    });

    it('should wrap narrow sidebar controls instead of overflowing them', () => {
        const html = new SchemaSearchHtmlGenerator('test-session-id').generateHtml();

        expect(html).toContain('.options-row {');
        expect(html).toContain('flex-wrap: wrap;');
        expect(html).toContain('label.grow-label');
        expect(html).toContain('min-width: 0;');
    });
});
