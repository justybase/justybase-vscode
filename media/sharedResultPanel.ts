/**
 * ES module entry for the shared React Result Panel webview.
 *
 * This entry deliberately does not import the legacy DOM renderer. The shared
 * surface owns its bootstrap, state and rendering; the host only serves the
 * webview shell and postMessage bridge. Dynamic analysis surfaces become real
 * chunks instead of being inlined into the initial webview parse.
 */
import { mountSharedResultPanel } from './resultPanel/sharedView.js';

mountSharedResultPanel();
