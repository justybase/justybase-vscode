/**
 * Standalone ELK asset for the diagram webviews.
 *
 * The ERD, ETL and Visual Query Builder hosts expose this file through a
 * `justybase-elk-uri` meta tag and inject it only when the user runs
 * "Auto arrange". Building it separately keeps the graph engine out of all
 * three startup bundles while still producing a readable, source-mapped asset.
 */
import ELK from 'elkjs/lib/elk.bundled.js';

(globalThis as typeof globalThis & { ELK?: unknown }).ELK = ELK;
