/**
 * Options for the Vue-aware Domscribe Vite plugin.
 *
 * Mirrors the base transform plugin options — all options are passed through.
 * Adds `runtime` and `capture` namespaces for configuring runtime behavior
 * and Vue adapter capture settings.
 *
 * @module @domscribe/vue/vite/types
 */

import type { DomscribeRuntimeOptions } from '@domscribe/runtime';

export type { DomscribeRuntimeOptions };

/**
 * Vue adapter capture configuration.
 */
export interface DomscribeVueCaptureOptions {
  /** Maximum component tree depth. @default 50 */
  maxTreeDepth?: number;
}

export interface DomscribeVuePluginOptions {
  include?: RegExp;
  exclude?: RegExp;
  debug?: boolean;
  /**
   * Enable RFC 0001 style capture on both tiers with one flag:
   * build-time `styleSource` attribution in the manifest (transform tier)
   * and runtime `componentStyles` snapshots (runtime tier).
   *
   * `runtime.captureStyles` overrides the runtime tier when set explicitly.
   *
   * @default false
   */
  captureStyles?: boolean;
  relay?: {
    autoStart?: boolean;
    port?: number;
    host?: string;
    /**
     * Max request body size in bytes (only used if starting).
     *
     * @default 10485760 (10 MB)
     */
    bodyLimit?: number;

    /**
     * Browser origins allowed to use the relay besides localhost and this
     * machine's own addresses, e.g. `http://myapp.test:3000` (only used if
     * starting).
     */
    allowedOrigins?: string[];
  };
  overlay?:
    | boolean
    | {
        initialMode?: 'collapsed' | 'expanded';
        debug?: boolean;
      };
  /** RuntimeManager configuration (phase, PII redaction, block selectors). */
  runtime?: DomscribeRuntimeOptions;
  /** Vue adapter capture configuration (tree depth). */
  capture?: DomscribeVueCaptureOptions;
}
