const esbuild = require('esbuild');
const fs = require('fs');

// Marketplace artifacts must stay reviewable. Minification is opt-in and is
// intentionally not used by the packaging or release scripts.
const minify = process.argv.includes('--minify');

// esbuild defines process.env.NODE_ENV as "development" when minification is
// disabled. That would ship the React development runtime in webviews. The
// browser bundles are production UI even when they stay readable, so opt into
// the production dependency branches explicitly without enabling minification.
const browserDefine = { 'process.env.NODE_ENV': '"production"' };

async function main() {
  // Splitting changes chunk hashes. Remove previous chunks so an incremental
  // build cannot leave obsolete files for a later package run.
  if (fs.existsSync('dist/media')) {
    for (const entry of fs.readdirSync('dist/media')) {
      if (/^chunk-.*\.js(?:\.map)?$/u.test(entry)) {
        fs.rmSync(`dist/media/${entry}`, { force: true });
      }
    }
  }

  // The ERD entrypoint was renamed when the React Flow renderer replaced the
  // DOM/SVG implementation. Remove only its generated leftovers so an
  // incremental build cannot package an obsolete renderer.
  for (const staleAsset of [
    'dist/media/erdView.js',
    'dist/media/erdView.js.map',
    'dist/media/erdView.css',
    'dist/media/erdView.css.map',
  ]) {
    fs.rmSync(staleAsset, { force: true });
  }

  // The VS Code shared Result Panel loads package-owned styles from a separate
  // stylesheet in its webview.
  const sharedGridStyleSource = './packages/ui-react/src/resultGrid.css';
  const sharedGridStyleTarget = 'dist/media/sharedResultGrid.css';
  const syncSharedGridStyle = async () => {
    fs.mkdirSync('dist/media', { recursive: true });
    await esbuild.build({
      entryPoints: [sharedGridStyleSource],
      bundle: true,
      loader: { '.css': 'css' },
      outfile: sharedGridStyleTarget,
      sourcemap: false,
      minify,
      logLevel: 'silent',
    });
  };
  await syncSharedGridStyle();

  // These libraries are loaded as globals by several webviews. Build them from
  // their published ESM sources instead of shipping upstream production/minified
  // UMD files, so Marketplace artifacts stay readable and source-mapped.
  const tanStackTableCtx = await esbuild.context({
    entryPoints: ['./media/tanstack-table-core-entry.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'TableCore',
    minify,
    define: browserDefine,
    sourcemap: true,
    sourcesContent: true,
    platform: 'browser',
    outfile: 'media/tanstack-table-core.js',
    logLevel: 'info',
  });

  const tanStackVirtualCtx = await esbuild.context({
    entryPoints: ['./node_modules/@tanstack/virtual-core/dist/esm/index.js'],
    bundle: true,
    format: 'iife',
    globalName: 'VirtualCore',
    minify,
    define: browserDefine,
    sourcemap: true,
    sourcesContent: true,
    platform: 'browser',
    outfile: 'media/tanstack-virtual-core.js',
    logLevel: 'info',
  });

  // ELK is injected on demand by the three diagram webviews. Building it as a
  // separate readable, source-mapped asset keeps the graph engine out of every
  // webview startup bundle and ships one asset instead of three embedded copies.
  const elkAssetCtx = await esbuild.context({
    entryPoints: ['./media/diagram/elkBundle.ts'],
    bundle: true,
    format: 'iife',
    minify,
    define: browserDefine,
    sourcemap: true,
    sourcesContent: true,
    platform: 'browser',
    // The published ELK bundle contains generated lines far above the
    // Marketplace readability gate. Let esbuild wrap them while keeping the
    // generated source map in sync.
    lineLimit: 2000,
    outfile: 'dist/media/elk.bundled.js',
    logLevel: 'info',
  });

  // Main extension bundle
  const extensionCtx = await esbuild.context({
    entryPoints: ['./src/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify,
    sourcemap: true,
    sourcesContent: true,
    platform: 'node',
    outfile: 'dist/extension.js',
    // snappyjs is pure JS and must be bundled — VSIX is packaged with --no-dependencies.
    external: ['vscode'],
    logLevel: 'info',
  });

  // Webview app entrypoints share ES module chunks. This keeps ECharts out of
  // the initial Result Panel parse and deduplicates vendor code (React,
  // Chevrotain/shared validation) across the designer and panel webviews.
  const webviewEntryPoints = [
    './media/sharedResultPanel.ts',
    './media/spreadsheetPreview.ts',
    './media/editDataPanel.ts',
    './media/queryHistory.ts',
    './media/queryHistoryExtended.ts',
    './media/snippets.ts',
    './media/joinKnowledge.ts',
    './media/sessionMonitor.ts',
    './media/securityPanel.ts',
    './media/importWizard.ts',
    './media/migrationWizard.ts',
    './media/fileConnectionPanel.ts',
    './media/visualQueryBuilder.tsx',
    './media/tableDesigner.ts',
    './media/db2IndexDesigner.ts',
    './media/db2PartitionDesigner.ts',
    './media/mysqlIndexDesigner.ts',
    './media/mysqlPartitionDesigner.ts',
    './media/mysqlAlterTableDesigner.ts',
    './media/postgresqlAlterTableDesigner.ts',
    './media/postgresqlIndexDesigner.ts',
    './media/explainPlanGraph.ts',
    './media/databaseAnalysis.ts',
    './media/erdDiagram.tsx',
    './media/etlDiagram.tsx',
    './media/testDataGenerator.ts'
  ].filter(f => fs.existsSync(f));

  const webviewCtx = await esbuild.context({
    entryPoints: webviewEntryPoints,
    bundle: true,
    format: 'esm',
    splitting: true,
    minify,
    define: browserDefine,
    sourcemap: true,
    sourcesContent: true,
    platform: 'browser',
    outdir: 'dist/media',
    entryNames: '[name]',
    chunkNames: 'chunk-[hash]',
    jsx: 'automatic',
    lineLimit: 120,
    logLevel: 'info',
  });

  // The search worker is not an app entrypoint and is loaded outside a module
  // graph, so it stays a classic IIFE asset.
  const searchWorkerEntryPoints = ['./media/searchWorker.ts'].filter(f => fs.existsSync(f));
  const searchWorkerCtx = await esbuild.context({
    entryPoints: searchWorkerEntryPoints,
    bundle: true,
    format: 'iife',
    minify,
    define: browserDefine,
    sourcemap: true,
    sourcesContent: true,
    platform: 'browser',
    outfile: 'dist/media/searchWorker.js',
    logLevel: 'info',
  });

  // Language server bundle
  const serverCtx = await esbuild.context({
    entryPoints: ['./src/server/main.ts'],
    bundle: true,
    format: 'cjs',
    minify,
    sourcemap: true,
    sourcesContent: true,
    platform: 'node',
    outfile: 'dist/server/main.js',
    external: ['vscode'],
    logLevel: 'info',
  });

  // Metadata disk compression worker (off main extension host thread)
  const metadataWorkerCtx = await esbuild.context({
    entryPoints: ['./src/metadata/diskStorage/metadataDiskCompress.worker.ts'],
    bundle: true,
    format: 'cjs',
    minify,
    sourcemap: true,
    sourcesContent: true,
    platform: 'node',
    outfile: 'dist/metadataDiskCompress.worker.js',
    external: ['vscode'],
    logLevel: 'info',
  });

  // Netezza MCP server (stdio + http transports). Runs as a child process of
  // the extension host; connection details arrive via environment variables.
  const mcpServerCtx = await esbuild.context({
    entryPoints: ['./src/mcp/mcpServerEntry.ts'],
    bundle: true,
    format: 'cjs',
    minify,
    sourcemap: true,
    sourcesContent: true,
    platform: 'node',
    outfile: 'dist/mcp/mcpServer.js',
    external: ['vscode'],
    logLevel: 'info',
  });

  const watch = process.argv.includes('--watch');

  if (watch) {
    fs.watchFile(sharedGridStyleSource, { interval: 250 }, syncSharedGridStyle);
    await Promise.all([
      tanStackTableCtx.watch(),
      tanStackVirtualCtx.watch(),
      elkAssetCtx.watch(),
      extensionCtx.watch(),
      webviewCtx.watch(),
      searchWorkerCtx.watch(),
      serverCtx.watch(),
      metadataWorkerCtx.watch(),
      mcpServerCtx.watch(),
    ]);
  } else {
    await Promise.all([
      tanStackTableCtx.rebuild(),
      tanStackVirtualCtx.rebuild(),
      elkAssetCtx.rebuild(),
      extensionCtx.rebuild(),
      webviewCtx.rebuild(),
      searchWorkerCtx.rebuild(),
      serverCtx.rebuild(),
      metadataWorkerCtx.rebuild(),
      mcpServerCtx.rebuild(),
    ]);
    await Promise.all([
      tanStackTableCtx.dispose(),
      tanStackVirtualCtx.dispose(),
      elkAssetCtx.dispose(),
      extensionCtx.dispose(),
      webviewCtx.dispose(),
      searchWorkerCtx.dispose(),
      serverCtx.dispose(),
      metadataWorkerCtx.dispose(),
      mcpServerCtx.dispose(),
    ]);
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
