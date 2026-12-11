export class SchemaSearchHtmlGenerator {

    constructor(private sessionId: string) {
    }

    public generateHtml(): string {
        return `<!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Schema Search</title>
        <style>
            body {
                font-family: var(--vscode-font-family);
                font-size: var(--vscode-font-size);
                padding: 0;
                margin: 0;
                color: var(--vscode-foreground);
                background-color: var(--vscode-sideBar-background);
                display: flex;
                flex-direction: column;
                height: 100vh;
                overflow: hidden;
            }
            :root {
                color-scheme: light dark;
            }
            select {
                background-color: var(--vscode-dropdown-background, var(--vscode-input-background));
                color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
                border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, var(--vscode-panel-border)));
                padding: 1px 4px;
                border-radius: 2px;
                cursor: pointer;
                font-size: 12px;
                line-height: 16px;
                font-family: var(--vscode-font-family);
                outline: none;
                max-width: 100%;
                min-width: 0;
            }
            select:focus-visible {
                border-color: var(--vscode-focusBorder);
                outline: 1px solid var(--vscode-focusBorder);
                outline-offset: -1px;
            }
            select option,
            select optgroup {
                background-color: var(--vscode-dropdown-background, var(--vscode-input-background));
                color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
            }
            select:disabled {
                opacity: 0.6;
                cursor: not-allowed;
            }
            .search-box {
                display: flex;
                gap: 4px;
                padding: 6px 8px 2px;
                flex-shrink: 0;
                background-color: var(--vscode-sideBar-background);
            }
            input {
                flex-grow: 1;
                min-width: 0;
                padding: 2px 6px;
                background: var(--vscode-input-background);
                color: var(--vscode-input-foreground);
                border: 1px solid var(--vscode-input-border);
                font-size: var(--vscode-font-size);
                line-height: 18px;
            }
            input[type="checkbox"] {
                margin: 0;
                flex-shrink: 0;
            }
            button {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                background-color: var(--vscode-button-secondaryBackground);
                color: var(--vscode-button-secondaryForeground);
                border: 1px solid var(--vscode-contrastBorder, transparent);
                padding: 1px 8px;
                cursor: pointer;
                border-radius: 2px;
                font-family: var(--vscode-font-family);
                font-size: 12px;
                line-height: 18px;
                flex-shrink: 0;
            }
            button:hover { background-color: var(--vscode-button-secondaryHoverBackground); }
            button.primary { background-color: var(--vscode-button-background); color: var(--vscode-button-foreground); }
            button.primary:hover { background-color: var(--vscode-button-hoverBackground); }
            button:disabled { opacity: 0.6; cursor: default; }
            #status {
                padding: 2px 8px 4px 22px;
                flex-shrink: 0;
                font-size: 11px;
                line-height: 16px;
                color: var(--vscode-descriptionForeground);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            #status:empty {
                display: none;
            }
            #status.status-error { color: var(--vscode-errorForeground); }
            #status.status-warning { color: var(--vscode-editorWarning-foreground, var(--vscode-descriptionForeground)); }
            .results {
                padding: 0;
                margin: 0;
                flex-grow: 1;
                overflow-y: auto;
            }
            .empty-state {
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                padding: 16px 12px;
                text-align: center;
                color: var(--vscode-descriptionForeground);
                gap: 4px;
            }
            .empty-state-icon {
                font-size: 18px;
                opacity: 0.7;
            }
            .empty-state-title {
                font-size: 12px;
                font-weight: 600;
                color: var(--vscode-foreground);
            }
            .empty-state-detail {
                font-size: 11px;
                max-width: 260px;
                line-height: 1.4;
            }
            .results-inner {
                padding: 0 0 8px;
            }
            .result-group {
                margin: 0;
                background: transparent;
            }
            .result-group + .result-group {
                border-top: 1px solid color-mix(in srgb, var(--vscode-panel-border) 55%, transparent);
            }
            .result-group.group-priority-table { --group-accent: var(--vscode-symbolIcon-classForeground, #4ec9b0); }
            .result-group.group-priority-view { --group-accent: var(--vscode-symbolIcon-interfaceForeground, #75beff); }
            .result-group.group-priority-column { --group-accent: var(--vscode-symbolIcon-fieldForeground, #b180d7); }
            .result-group.group-priority-other { --group-accent: var(--vscode-descriptionForeground); }
            .group-header {
                padding: 1px 8px 1px 2px;
                min-height: 22px;
                box-sizing: border-box;
                font-weight: 600;
                font-size: 11px;
                letter-spacing: 0.04em;
                text-transform: uppercase;
                color: var(--vscode-foreground);
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                cursor: pointer;
                user-select: none;
                position: sticky;
                top: 0;
                z-index: 10;
                background: var(--vscode-sideBar-background);
            }
            .group-header:hover {
                background: var(--vscode-list-hoverBackground);
            }
            .group-header-label {
                display: flex;
                align-items: center;
                gap: 4px;
                min-width: 0;
                overflow: hidden;
                white-space: nowrap;
                text-overflow: ellipsis;
            }
            .group-type-icon {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 16px;
                height: 16px;
                font-size: 13px;
                line-height: 16px;
                color: var(--group-accent);
                flex-shrink: 0;
            }
            .group-count {
                color: var(--vscode-descriptionForeground);
                font-size: 11px;
                font-weight: 400;
                letter-spacing: 0;
                flex-shrink: 0;
            }
            .group-toggle {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 16px;
                height: 16px;
                flex-shrink: 0;
            }
            .group-toggle::before {
                content: '▼';
                display: inline-block;
                font-size: 8px;
                transition: transform 0.15s;
            }
            .group-toggle.collapsed::before {
                transform: rotate(-90deg);
            }
            .group-items.collapsed {
                display: none;
            }
            .result-row {
                padding: 1px 8px 1px 22px;
                display: flex;
                flex-direction: column;
                cursor: pointer;
            }
            .result-row:hover,
            .result-row:focus-visible {
                background: var(--vscode-list-hoverBackground);
            }
            .result-row:focus-visible {
                outline: 1px solid var(--vscode-focusBorder);
                outline-offset: -1px;
            }
            .result-row-main {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
                min-height: 20px;
                line-height: 20px;
            }
            .result-badges {
                display: flex;
                align-items: center;
                gap: 4px;
                margin-left: auto;
                flex-shrink: 0;
            }
            .result-name {
                font-weight: 400;
                font-size: var(--vscode-font-size);
                color: var(--vscode-foreground);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                flex-shrink: 0;
                max-width: 60%;
            }
            .result-meta {
                font-size: calc(var(--vscode-font-size) - 1px);
                line-height: 20px;
                color: var(--vscode-descriptionForeground);
                display: flex;
                flex-wrap: nowrap;
                align-items: center;
                gap: 4px;
                min-width: 0;
                overflow: hidden;
                white-space: nowrap;
                flex: 1 1 auto;
            }
            .result-meta > * {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                flex-shrink: 1;
            }
            .result-meta .cache-badge {
                flex-shrink: 0;
            }
            .snippet-line {
                font-family: var(--vscode-editor-font-family, monospace);
                font-size: calc(var(--vscode-font-size) - 1px);
                line-height: 16px;
                color: var(--vscode-descriptionForeground);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .meta-separator {
                opacity: 0.45;
                user-select: none;
                flex-shrink: 0;
            }
            .meta-path {
                font-size: inherit;
            }
            .cache-badge {
                font-size: 11px;
                line-height: 16px;
                color: var(--vscode-descriptionForeground);
                background: transparent;
                padding: 0 2px;
                flex-shrink: 0;
                white-space: nowrap;
            }
            .spinner {
                border: 2px solid transparent;
                border-top: 2px solid var(--vscode-progressBar-background);
                border-radius: 50%;
                width: 14px;
                height: 14px;
                animation: spin 1s linear infinite;
                display: inline-block;
                vertical-align: middle;
                margin-right: 8px;
            }
            @keyframes spin {
                0% { transform: rotate(0deg); }
                100% { transform: rotate(360deg); }
            }
            .options-row {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 4px 6px;
                padding: 2px 8px 4px;
                font-size: 12px;
                background-color: var(--vscode-sideBar-background);
            }
            .options-row label {
                display: flex;
                align-items: center;
                gap: 4px;
                cursor: pointer;
                flex-shrink: 0;
            }
            .options-row label.grow-label {
                flex: 1 1 130px;
                max-width: 260px;
                min-width: 0;
            }
            .options-row label.grow-label select {
                flex: 1 1 auto;
                text-overflow: ellipsis;
            }
            .controls-cluster {
                display: flex;
                align-items: center;
                gap: 4px;
                margin-left: auto;
                flex-shrink: 0;
                flex-wrap: nowrap;
            }
            .toggle-check {
                position: relative;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 24px;
                height: 22px;
                padding: 0 6px;
                border: 1px solid var(--vscode-panel-border);
                border-radius: 2px;
                cursor: pointer;
                color: var(--vscode-descriptionForeground);
                font-size: 11px;
                font-weight: 600;
                line-height: 1;
                user-select: none;
                box-sizing: border-box;
            }
            .toggle-check input {
                position: absolute;
                inset: 0;
                opacity: 0;
                margin: 0;
                cursor: pointer;
            }
            .toggle-check:hover {
                color: var(--vscode-foreground);
                background: var(--vscode-list-hoverBackground);
            }
            .toggle-check:has(input:checked) {
                color: var(--vscode-foreground);
                border-color: var(--vscode-focusBorder);
                background: color-mix(in srgb, var(--vscode-focusBorder) 16%, transparent);
            }
            .toggle-check:has(input:focus-visible) {
                outline: 1px solid var(--vscode-focusBorder);
                outline-offset: -1px;
            }
            .whole-word-icon {
                text-decoration: underline;
                text-underline-offset: 2px;
            }
            .icon-btn {
                width: 24px;
                height: 22px;
                padding: 0;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                background: transparent;
                border: 1px solid transparent;
                color: var(--vscode-foreground);
            }
            .icon-btn:hover {
                background: var(--vscode-list-hoverBackground);
            }
            @media (max-width: 560px) {
                .options-row label.grow-label {
                    max-width: none;
                }
            }
            @media (max-width: 320px) {
                .controls-cluster {
                    flex-wrap: wrap;
                    margin-left: 0;
                }
                .options-row label.grow-label {
                    flex-basis: 100%;
                    max-width: none;
                }
            }
            .searching-indicator {
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 12px;
                color: var(--vscode-descriptionForeground);
            }
            .facet-row {
                display: flex;
                gap: 4px 8px;
                padding: 2px 8px 4px;
                flex-wrap: wrap;
                font-size: 12px;
                background: var(--vscode-sideBar-background);
                flex-shrink: 0;
            }
            .facet-row label {
                display: flex;
                align-items: center;
                gap: 4px;
                color: var(--vscode-foreground);
                flex: 1 1 80px;
                min-width: 0;
            }
            .facet-row select {
                flex: 1 1 auto;
                min-width: 0;
            }
            .empty-state-compact {
                padding: 12px 16px 16px;
            }
            .empty-state-compact .empty-state-title {
                font-size: 12px;
                font-weight: 500;
            }
            .empty-state-compact .empty-state-detail {
                font-size: 11px;
            }
        </style>
    </head>
    <body>
        <div class="search-box">
            <input type="text" id="searchInput" placeholder="Search tables, columns, view definitions, procedure source..." />
            <button id="searchBtn" class="primary">Search</button>
            <button id="cancelBtn" style="display: none;" title="Cancel search">✕</button>
            <button id="resetBtn" title="Reset search">↺</button>
        </div>
        <div class="options-row">
            <label class="grow-label">
                <select id="sourceModeSelect" aria-label="Search mode" title="Search mode">
                    <option value="">Objects Only</option>
                    <option value="raw">Source: Raw</option>
                    <option value="objectsRaw">Objects + Source Raw</option>
                    <option value="noComments">Source: No Comments</option>
                    <option value="noCommentsNoLiterals">Source: No Comments / Strings</option>
                </select>
            </label>
            <div class="controls-cluster">
                <label class="toggle-check" title="Match Case (source modes only)">
                    <input type="checkbox" id="caseSensitiveToggle" aria-label="Match Case" />
                    <span aria-hidden="true">Aa</span>
                </label>
                <label class="toggle-check" title="Match Whole Word (source modes only)">
                    <input type="checkbox" id="wholeWordToggle" aria-label="Match Whole Word" />
                    <span aria-hidden="true" class="whole-word-icon">ab</span>
                </label>
                <label class="toggle-check" title="Use Regular Expression (source modes only)">
                    <input type="checkbox" id="regexToggle" aria-label="Use Regular Expression" />
                    <span aria-hidden="true">.*</span>
                </label>
                <button id="exportXlsbBtn" class="icon-btn" title="Export to XLSB" aria-label="Export to XLSB"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 1.8v7.6"/><path d="m4.7 6.4 3.3 3.3 3.3-3.3"/><path d="M2.4 12.2v1.6h11.2v-1.6"/></svg></button>
                <button id="settingsToggleBtn" class="icon-btn" title="Search Settings" aria-label="Search Settings"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M1.8 5h12.4M1.8 11h12.4"/><circle cx="5.4" cy="5" r="1.7" fill="currentColor" stroke="none"/><circle cx="10.6" cy="11" r="1.7" fill="currentColor" stroke="none"/></svg></button>
            </div>
        </div>
        <div id="advancedOptions" style="display: none; padding: 4px 8px; background-color: var(--vscode-sideBar-background); font-size: 12px; gap: 4px 10px; flex-wrap: wrap;">
            <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; flex: 1 1 180px; min-width: 0;">
                Connection:
                <select id="connectionSelect" style="flex: 1 1 auto; min-width: 0;">
                    <option value="">Auto (Active SQL tab / Active connection)</option>
                </select>
            </label>
            <label style="display: flex; align-items: center; gap: 4px; cursor: pointer;">
                Sort:
                <select id="sortSelect">
                    <option value="db_name">Database, then Name</option>
                    <option value="name">Name</option>
                    <option value="type_name">Type, then Name</option>
                </select>
            </label>
        </div>
        <div id="facetRow" class="facet-row" style="display: none;">
            <label>
                <select id="typeFilter" data-all-label="Type" aria-label="Filter by type" title="Filter by type">
                    <option value="">Type: All</option>
                </select>
            </label>
            <label>
                <select id="schemaFilter" data-all-label="Schema" aria-label="Filter by schema" title="Filter by schema">
                    <option value="">Schema: All</option>
                </select>
            </label>
            <label>
                <select id="matchTypeFilter" data-all-label="Match" aria-label="Filter by match type" title="Filter by match type">
                    <option value="">Match: All</option>
                </select>
            </label>
        </div>
        <div id="status"></div>
        <div class="results" id="resultsList" role="listbox" aria-label="Search results"></div>

        <script>
            try {
                /**
                 * @typedef {import('../src/contracts/webviews/schemaSearchContracts').SchemaSearchConnectionOption} SchemaSearchConnectionOption
                 * @typedef {import('../src/contracts/webviews/schemaSearchContracts').SchemaSearchHostToWebviewMessage} SchemaSearchHostToWebviewMessage
                 * @typedef {import('../src/contracts/webviews/schemaSearchContracts').SchemaSearchPersistedState} SchemaSearchPersistedState
                 * @typedef {import('../src/contracts/webviews/schemaSearchContracts').SchemaSearchResultItem} SchemaSearchResultItem
                 * @typedef {import('../src/contracts/webviews/schemaSearchContracts').SchemaSearchSourceMode} SchemaSearchSourceMode
                 * @typedef {import('../src/contracts/webviews/schemaSearchContracts').SchemaSearchWebviewToHostMessage} SchemaSearchWebviewToHostMessage
                 * @typedef {{ postMessage: (message: SchemaSearchWebviewToHostMessage) => void, getState: () => unknown, setState: (state: unknown) => void }} SchemaSearchVsCodeApi
                 */

                /** @type {SchemaSearchVsCodeApi} */
                const vscode = acquireVsCodeApi();
                const searchInput = document.getElementById('searchInput');
                const searchBtn = document.getElementById('searchBtn');
                const cancelBtn = document.getElementById('cancelBtn');
                const resetBtn = document.getElementById('resetBtn');
                const sourceModeSelect = document.getElementById('sourceModeSelect');
                const connectionSelect = document.getElementById('connectionSelect');
                const resultsList = document.getElementById('resultsList');
                const status = document.getElementById('status');
                const facetRow = document.getElementById('facetRow');
                const typeFilter = document.getElementById('typeFilter');
                const schemaFilter = document.getElementById('schemaFilter');
                const matchTypeFilter = document.getElementById('matchTypeFilter');

                let isSearching = false;
                let allResults = [];
                let recentResults = [];
                let hadStreamingResults = false;

                /**
                 * @param {SchemaSearchWebviewToHostMessage} message
                 */
                function postToHost(message) {
                    vscode.postMessage(message);
                }

                /**
                 * @param {unknown} message
                 * @returns {SchemaSearchHostToWebviewMessage}
                 */
                function asHostMessage(message) {
                    return message;
                }

                function clearStatusClasses() {
                    status.classList.remove('status-error', 'status-warning');
                }

                function showInitialEmptyState() {
                    facetRow.style.display = 'none';
                    if (recentResults.length > 0) {
                        renderResults(recentResults);
                        const hint = document.createElement('div');
                        hint.className = 'empty-state empty-state-compact';
                        hint.innerHTML = \`
                            <div class="empty-state-title">Search schema objects</div>
                            <div class="empty-state-detail">Enter at least 2 characters to search tables, columns, views, and more.</div>
                        \`;
                        resultsList.appendChild(hint);
                        return;
                    }

                    resultsList.innerHTML = \`
                        <div class="empty-state">
                            <div class="empty-state-icon">🔍</div>
                            <div class="empty-state-title">Search schema objects</div>
                            <div class="empty-state-detail">Search tables, columns, views, procedures, and source code. Minimum 2 characters.</div>
                        </div>
                    \`;
                }

                function showNoResultsEmptyState() {
                    resultsList.innerHTML = \`
                        <div class="empty-state">
                            <div class="empty-state-icon">🔍</div>
                            <div class="empty-state-title">No results found</div>
                            <div class="empty-state-detail">Try a different term or switch the search mode.</div>
                        </div>
                    \`;
                }

                function showSearchingIndicator() {
                    resultsList.innerHTML = '<div class="searching-indicator"><span class="spinner"></span> Searching...</div>';
                }

                function updateResultStatus(extraMessage) {
                    clearStatusClasses();
                    if (extraMessage) {
                        status.textContent = extraMessage;
                        return;
                    }
                    if (allResults.length === 0) {
                        status.textContent = '';
                        return;
                    }
                    const countLabel = allResults.length === 1 ? '1 result' : allResults.length + ' results';
                    if (isSearching) {
                        status.textContent = countLabel + ' · searching...';
                    } else if (hadStreamingResults) {
                        status.textContent = countLabel + ' · cache + database';
                    } else {
                        status.textContent = countLabel;
                    }
                }

                // Session ID to differentiate between VS Code sessions
                const currentSessionId = '${this.sessionId}';
                
                // Initialize state with all persisted fields
                const storedState = vscode.getState();
                
                // Check if state is from a different session (VS Code was restarted)
                /** @type {SchemaSearchPersistedState} */
                let state;
                if (storedState && storedState.sessionId === currentSessionId) {
                    // Same session - restore state (panel was hidden/shown)
                    state = storedState;
                } else {
                    // Different session or no state - start fresh (VS Code was restarted)
                    state = { 
                        sessionId: currentSessionId,
                        sortBy: 'db_name',
                        searchTerm: '',
                        sourceMode: '',
                        connectionName: '',
                        results: [],
                        typeFilter: '',
                        schemaFilter: '',
                        matchTypeFilter: ''
                    };
                }
                
                // Restore UI state from persisted state
                const sortSelect = document.getElementById('sortSelect');
                sortSelect.value = state.sortBy || 'db_name';
                searchInput.value = state.searchTerm || '';
                sourceModeSelect.value = state.sourceMode || '';
                connectionSelect.value = state.connectionName || '';
                typeFilter.value = state.typeFilter || '';
                schemaFilter.value = state.schemaFilter || '';
                matchTypeFilter.value = state.matchTypeFilter || '';
                
                // Restore results if available (only from same session)
                if (state.results && state.results.length > 0) {
                    allResults = state.results;
                    renderResults(allResults);
                    updateFacetControls(collectFacetsFromResults(allResults));
                    updateResultStatus();
                } else {
                    showInitialEmptyState();
                }
                
                // Helper function to save current state
                function saveState() {
                    const currentState = vscode.getState() || {};
                    vscode.setState({
                        ...currentState,
                        sessionId: currentSessionId,
                        sortBy: sortSelect.value,
                        searchTerm: searchInput.value,
                        sourceMode: sourceModeSelect.value,
                        connectionName: connectionSelect.value,
                        typeFilter: typeFilter.value,
                        schemaFilter: schemaFilter.value,
                        matchTypeFilter: matchTypeFilter.value,
                        results: allResults
                    });
                }

                function populateFacetSelect(select, values, selectedValue) {
                    const current = selectedValue || select.value || '';
                    const allLabel = select.getAttribute('data-all-label');
                    select.innerHTML = '<option value="">' + (allLabel ? allLabel + ': All' : 'All') + '</option>';
                    values.forEach(value => {
                        const option = document.createElement('option');
                        option.value = value;
                        option.textContent = value;
                        select.appendChild(option);
                    });
                    if ([...select.options].some(option => option.value === current)) {
                        select.value = current;
                    }
                }

                /**
                 * @param {SchemaSearchResultItem[]} results
                 */
                function collectFacetsFromResults(results) {
                    const types = new Set();
                    const schemas = new Set();
                    const matchTypes = new Set();
                    results.forEach(item => {
                        if (item.TYPE) {
                            types.add(item.TYPE.toUpperCase());
                        }
                        if (item.SCHEMA) {
                            schemas.add(item.SCHEMA.toUpperCase());
                        }
                        matchTypes.add((item.MATCH_TYPE || 'NAME').toUpperCase());
                    });
                    return {
                        types: Array.from(types).sort(),
                        schemas: Array.from(schemas).sort(),
                        matchTypes: Array.from(matchTypes).sort(),
                    };
                }

                function updateFacetControls(facets) {
                    const resolvedFacets = facets || (allResults.length > 0 ? collectFacetsFromResults(allResults) : null);
                    if (!resolvedFacets) {
                        facetRow.style.display = 'none';
                        return;
                    }
                    populateFacetSelect(typeFilter, resolvedFacets.types || [], state.typeFilter);
                    populateFacetSelect(schemaFilter, resolvedFacets.schemas || [], state.schemaFilter);
                    populateFacetSelect(matchTypeFilter, resolvedFacets.matchTypes || [], state.matchTypeFilter);
                    facetRow.style.display = allResults.length > 0 ? 'flex' : 'none';
                }

                function getFilteredResults() {
                    const typeValue = (typeFilter.value || '').toUpperCase();
                    const schemaValue = (schemaFilter.value || '').toUpperCase();
                    const matchValue = (matchTypeFilter.value || '').toUpperCase();
                    return allResults.filter(item => {
                        if (typeValue && (item.TYPE || '').toUpperCase() !== typeValue) return false;
                        if (schemaValue && (item.SCHEMA || '').toUpperCase() !== schemaValue) return false;
                        if (matchValue && (item.MATCH_TYPE || 'NAME').toUpperCase() !== matchValue) return false;
                        return true;
                    });
                }

                [typeFilter, schemaFilter, matchTypeFilter].forEach(select => {
                    select.addEventListener('change', () => {
                        saveState();
                        if (allResults.length > 0) {
                            renderResults(getFilteredResults());
                            updateResultStatus();
                        }
                    });
                });
                
                sortSelect.addEventListener('change', () => {
                    saveState();
                    if (allResults.length > 0) {
                        renderResults(allResults);
                        updateResultStatus();
                    }
                });

                // Save search term on input change
                searchInput.addEventListener('input', () => {
                    const currentState = vscode.getState() || {};
                    vscode.setState({ ...currentState, searchTerm: searchInput.value });
                });
                
                // Save source mode on change
                sourceModeSelect.addEventListener('change', () => {
                    const currentState = vscode.getState() || {};
                    vscode.setState({ ...currentState, sourceMode: sourceModeSelect.value });
                });

                connectionSelect.addEventListener('change', () => {
                    const currentState = vscode.getState() || {};
                    vscode.setState({ ...currentState, connectionName: connectionSelect.value });
                    postToHost({
                        type: 'requestRecents',
                        connectionName: connectionSelect.value || undefined,
                    });
                });

                document.getElementById('exportXlsbBtn').addEventListener('click', () => {
                    if (allResults.length > 0) {
                        postToHost({ type: 'exportXlsb', results: allResults });
                    }
                });

                document.getElementById('settingsToggleBtn').addEventListener('click', () => {
                    const advancedOptions = document.getElementById('advancedOptions');
                    advancedOptions.style.display = advancedOptions.style.display === 'none' ? 'flex' : 'none';
                });

                function setSearchingState(searching) {
                    isSearching = searching;
                    cancelBtn.style.display = searching ? 'inline-flex' : 'none';
                    searchBtn.disabled = searching;
                    if (!searching && allResults.length > 0) {
                        updateResultStatus();
                    }
                }

                function getSourceSearchOptions() {
                    const caseSensitive = document.getElementById('caseSensitiveToggle');
                    const wholeWord = document.getElementById('wholeWordToggle');
                    const regex = document.getElementById('regexToggle');
                    const options = {};
                    if (caseSensitive && caseSensitive.checked) options.caseSensitive = true;
                    if (wholeWord && wholeWord.checked) options.wholeWord = true;
                    if (regex && regex.checked) options.regex = true;
                    return options;
                }

                function startSearch(term) {
                    allResults = [];
                    hadStreamingResults = false;
                    showSearchingIndicator();
                    clearStatusClasses();
                    status.textContent = '';
                    setSearchingState(true);

                    const sourceMode = sourceModeSelect.value;
                    const connectionName = connectionSelect.value || undefined;
                    const sourceOptions = getSourceSearchOptions();
                    if (sourceMode === 'objectsRaw') {
                        postToHost({ type: 'searchCombined', value: term, mode: 'raw', connectionName, ...sourceOptions });
                    } else if (sourceMode && sourceMode !== '') {
                        postToHost({ type: 'searchSource', value: term, mode: /** @type {SchemaSearchSourceMode} */ (sourceMode), connectionName, ...sourceOptions });
                    } else {
                        postToHost({ type: 'search', value: term, connectionName });
                    }
                }

                searchBtn.addEventListener('click', () => {
                    const term = searchInput.value.trim();
                    if (!term) {
                        return;
                    }
                    if (term.length < 2) {
                        clearStatusClasses();
                        status.classList.add('status-warning');
                        status.textContent = 'Search term must be at least 2 characters.';
                        return;
                    }
                    startSearch(term);
                });

                searchInput.addEventListener('keyup', (e) => {
                    if (e.key === 'Enter') {
                        searchBtn.click();
                    }
                });

                cancelBtn.addEventListener('click', () => {
                    postToHost({ type: 'cancel' });
                });

                resetBtn.addEventListener('click', () => {
                    postToHost({ type: 'reset' });
                });

                window.addEventListener('message', event => {
                    const message = asHostMessage(event.data);
                    switch (message.type) {
                        case 'results':
                            // Clear spinner or previous results if not appending or if spinner is still visible
                            if (!message.append || resultsList.querySelector('.searching-indicator')) {
                                resultsList.innerHTML = '';
                            }
                            
                            if (!message.append) {
                                allResults = [];
                            } else {
                                hadStreamingResults = true;
                            }
                            
                            allResults = allResults.concat(message.data);
                            allResults.sort((a, b) => {
                                const typeCompare = compareObjectTypesByPriority(a.TYPE || '', b.TYPE || '');
                                if (typeCompare !== 0) {
                                    return typeCompare;
                                }
                                const dbCompare = (a.DATABASE || '').localeCompare(b.DATABASE || '');
                                if (dbCompare !== 0) {
                                    return dbCompare;
                                }
                                return (a.NAME || '').localeCompare(b.NAME || '');
                            });
                            setSearchingState(false);
                            
                            if (allResults.length === 0) {
                                showNoResultsEmptyState();
                                clearStatusClasses();
                                status.textContent = 'No results found.';
                                facetRow.style.display = 'none';
                            } else {
                                updateFacetControls(collectFacetsFromResults(allResults));
                                renderResults(getFilteredResults());
                                updateResultStatus();
                            }
                            saveState();
                            break;
                        case 'searching':
                            clearStatusClasses();
                            updateResultStatus(message.message);
                            break;
                        case 'error':
                            setSearchingState(false);
                            if (resultsList.querySelector('.searching-indicator') && allResults.length === 0) {
                                showInitialEmptyState();
                            }
                            clearStatusClasses();
                            status.classList.add('status-error');
                            status.textContent = 'Error: ' + message.message;
                            break;
                        case 'cancelled':
                            setSearchingState(false);
                            if (resultsList.querySelector('.searching-indicator')) {
                                if (allResults.length > 0) {
                                    renderResults(allResults);
                                } else {
                                    showInitialEmptyState();
                                }
                            }
                            clearStatusClasses();
                            if (allResults.length > 0) {
                                const countLabel = allResults.length === 1 ? '1 result' : allResults.length + ' results';
                                status.textContent = 'Search cancelled — ' + countLabel + ' shown';
                            } else {
                                status.textContent = 'Search cancelled.';
                            }
                            break;
                        case 'reset':
                            setSearchingState(false);
                            hadStreamingResults = false;
                            searchInput.value = '';
                            allResults = [];
                            showInitialEmptyState();
                            clearStatusClasses();
                            status.textContent = '';
                            vscode.setState({ 
                                sessionId: currentSessionId,
                                sortBy: sortSelect.value,
                                searchTerm: '',
                                sourceMode: sourceModeSelect.value,
                                connectionName: connectionSelect.value,
                                results: []
                            });
                            postToHost({
                                type: 'requestRecents',
                                connectionName: connectionSelect.value || undefined,
                            });
                            break;
                        case 'recents':
                            recentResults = message.data || [];
                            if (allResults.length === 0 && !isSearching) {
                                showInitialEmptyState();
                            }
                            break;
                        case 'connections':
                            const selectedConnection = connectionSelect.value || state.connectionName || '';
                            connectionSelect.innerHTML = '<option value="">Auto (Active SQL tab / Active connection)</option>';
                            (message.connections || []).forEach(connection => {
                                const option = document.createElement('option');
                                option.value = connection.name;
                                option.textContent = connection.label;
                                connectionSelect.appendChild(option);
                            });
                            if ([...connectionSelect.options].some(option => option.value === selectedConnection)) {
                                connectionSelect.value = selectedConnection;
                            } else {
                                connectionSelect.value = '';
                            }
                            saveState();
                            break;
                    }
                });

                postToHost({ type: 'requestConnections' });

                function navigateToItem(item) {
                    postToHost({ 
                        type: 'navigate', 
                        database: item.DATABASE,
                        schema: item.SCHEMA,
                        name: item.NAME,
                        objType: item.TYPE,
                        parent: item.PARENT,
                        connectionName: item.connectionName
                    });
                }

                function escapeHtml(value) {
                    return String(value || '')
                        .replace(/&/g, '&amp;')
                        .replace(/</g, '&lt;')
                        .replace(/>/g, '&gt;')
                        .replace(/"/g, '&quot;')
                        .replace(/'/g, '&#39;');
                }

                /**
                 * @param {SchemaSearchResultItem} item
                 */
                function displayIdentifier(value) {
                    const trimmed = (value || '').trim();
                    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
                        return trimmed.slice(1, -1).replace(/""/g, '"');
                    }
                    return trimmed;
                }

                function formatQualifiedPath(item) {
                    const db = displayIdentifier(item.DATABASE);
                    const schema = displayIdentifier(item.SCHEMA);
                    if (db && schema) {
                        return db + '.' + schema;
                    }
                    if (db) {
                        return db;
                    }
                    if (schema) {
                        return schema;
                    }
                    return '';
                }

                /**
                 * @param {string} type
                 * @returns {'table' | 'view' | 'column' | 'other'}
                 */
                function getObjectTypeCategory(type) {
                    const normalized = (type || '').trim().toUpperCase();
                    if (
                        normalized === 'TABLE'
                        || normalized === 'EXTERNAL TABLE'
                        || (normalized.includes('TABLE') && !normalized.includes('VIEW'))
                    ) {
                        return 'table';
                    }
                    if (normalized === 'VIEW' || normalized.includes('VIEW')) {
                        return 'view';
                    }
                    if (normalized === 'COLUMN') {
                        return 'column';
                    }
                    return 'other';
                }

                /**
                 * @param {string} type
                 */
                function getObjectTypeSortPriority(type) {
                    const category = getObjectTypeCategory(type);
                    if (category === 'table') return 1;
                    if (category === 'view') return 2;
                    if (category === 'column') return 3;
                    return 4;
                }

                /**
                 * @param {string} typeA
                 * @param {string} typeB
                 */
                function compareObjectTypesByPriority(typeA, typeB) {
                    const priorityCompare = getObjectTypeSortPriority(typeA) - getObjectTypeSortPriority(typeB);
                    if (priorityCompare !== 0) {
                        return priorityCompare;
                    }
                    return typeA.localeCompare(typeB);
                }

                /**
                 * @param {string} type
                 */
                function getTypeGroupIcon(type) {
                    const category = getObjectTypeCategory(type);
                    if (category === 'table') return '⊞';
                    if (category === 'view') return '◫';
                    if (category === 'column') return '▤';
                    return '◇';
                }

                /**
                 * @param {SchemaSearchResultItem[]} items
                 * @param {string} sortVal
                 */
                function sortItemsWithinGroup(items, sortVal) {
                    const sorted = [...items];
                    if (sortVal === 'name') {
                        sorted.sort((a, b) => a.NAME.localeCompare(b.NAME));
                    } else if (sortVal === 'type_name') {
                        sorted.sort((a, b) => compareObjectTypesByPriority(a.TYPE, b.TYPE) || a.NAME.localeCompare(b.NAME));
                    } else {
                        sorted.sort((a, b) => (a.DATABASE || '').localeCompare(b.DATABASE || '') || a.NAME.localeCompare(b.NAME));
                    }
                    return sorted;
                }

                /**
                 * @param {HTMLElement} row
                 * @param {SchemaSearchResultItem} item
                 */
                function attachResultRowKeyboard(row, item) {
                    row.tabIndex = 0;
                    row.addEventListener('click', () => navigateToItem(item));
                    row.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            navigateToItem(item);
                        }
                    });
                }

                function renderResults(results) {
                    resultsList.innerHTML = '';
                    const inner = document.createElement('div');
                    inner.className = 'results-inner';
                    resultsList.appendChild(inner);

                    renderStandardResults(results, inner);
                }

                function renderStandardResults(results, container) {
                    const sortVal = sortSelect.value;
                    const groups = {};
                    results.forEach(item => {
                        const groupKey = item.TYPE;
                        if (!groups[groupKey]) groups[groupKey] = [];
                        groups[groupKey].push(item);
                    });
                    const sortedGroups = Object.keys(groups).sort(compareObjectTypesByPriority);
                    sortedGroups.forEach(type => {
                        const groupItems = sortItemsWithinGroup(groups[type], sortVal);
                        const category = getObjectTypeCategory(type);
                        const section = document.createElement('section');
                        section.className = 'result-group group-priority-' + category;

                        const groupHeader = document.createElement('div');
                        groupHeader.className = 'group-header';
                        groupHeader.innerHTML = \`
                            <span class="group-header-label">
                                <span class="group-toggle"></span>
                                <span class="group-type-icon" aria-hidden="true">\${getTypeGroupIcon(type)}</span>
                                <span>\${escapeHtml(type)}</span>
                            </span>
                            <span class="group-count">\${groupItems.length}</span>
                        \`;

                        const itemsContainer = document.createElement('div');
                        itemsContainer.className = 'group-items';
                        itemsContainer.setAttribute('role', 'group');
                        itemsContainer.setAttribute('aria-label', type);

                        groupHeader.addEventListener('click', () => {
                            const toggle = groupHeader.querySelector('.group-toggle');
                            toggle.classList.toggle('collapsed');
                            itemsContainer.classList.toggle('collapsed');
                        });

                        section.appendChild(groupHeader);
                        groupItems.forEach(item => {
                            const row = document.createElement('div');
                            const itemCategory = getObjectTypeCategory(item.TYPE);
                            row.className = 'result-row row-priority-' + itemCategory;
                            row.setAttribute('role', 'option');

                            const safeName = escapeHtml(item.NAME);
                            const safePath = escapeHtml(formatQualifiedPath(item));
                            const safeParent = escapeHtml(item.PARENT);
                            const safeDescription = escapeHtml(item.DESCRIPTION);

                            const metaParts = [];
                            if (safePath) {
                                metaParts.push('<span class="meta-path">' + safePath + '</span>');
                            }
                            if (item.PARENT) {
                                metaParts.push('<span>Parent: ' + safeParent + '</span>');
                            }
                            if (item.DESCRIPTION && item.DESCRIPTION !== 'Result from Cache' && item.DESCRIPTION !== 'Recent object') {
                                metaParts.push('<span title="' + safeDescription + '">' + safeDescription + '</span>');
                            }
                            if (item.MATCH_TYPE && item.MATCH_TYPE !== 'NAME' && item.MATCH_TYPE !== 'RECENT') {
                                metaParts.push('<span class="cache-badge">' + escapeHtml(item.MATCH_TYPE) + '</span>');
                            }
                            const metaHtml = metaParts.join('<span class="meta-separator">·</span>');

                            let badgesHtml = '';
                            if (item.MATCH_TYPE === 'RECENT') {
                                badgesHtml += '<span class="cache-badge">Recent</span>';
                            }
                            if (item.DESCRIPTION === 'Result from Cache') {
                                badgesHtml += '<span class="cache-badge">Cached</span>';
                            }
                            const snippetHtml = item.SNIPPET
                                ? '<div class="snippet-line" title="' + escapeHtml(item.SNIPPET) + '">' + escapeHtml(item.SNIPPET) + '</div>'
                                : '';

                            row.title = (item.NAME || '') + (safePath ? ' (' + formatQualifiedPath(item) + ')' : '');
                            row.innerHTML = \`
                                <div class="result-row-main">
                                    <span class="result-name" title="\${safeName}">\${safeName}</span>
                                    <span class="result-meta">\${metaHtml}</span>
                                    \${badgesHtml ? '<span class="result-badges">' + badgesHtml + '</span>' : ''}
                                </div>
                                \${snippetHtml}
                            \`;

                            attachResultRowKeyboard(row, item);
                            itemsContainer.appendChild(row);
                        });

                        section.appendChild(itemsContainer);
                        container.appendChild(section);
                    });
                }

            } catch (err) {
    const errDiv = document.createElement('div');
    errDiv.style.color = 'red';
    errDiv.innerText = 'Script Error: ' + err.message;
    document.body.appendChild(errDiv);
}
</script>
    </body>
    </html>`;
    }
}

