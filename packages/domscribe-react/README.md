# @domscribe/react

React adapter for Domscribe — fiber walking, props/state extraction, and bundler plugins.

## Install

```bash
npm install -D @domscribe/react
```

## Vite

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { domscribe } from '@domscribe/react/vite';

export default defineConfig({
  plugins: [react(), domscribe()],
});
```

## Webpack

```js
const { DomscribeWebpackPlugin } = require('@domscribe/react/webpack');

// Add to plugins array + add webpack loader rule
// (see @domscribe/transform README for full webpack config)
```

## Plugin Options

The React plugin extends the base transform plugin options with `runtime` and `capture` namespaces:

```ts
interface DomscribeReactPluginOptions {
  // Base transform options
  include?: RegExp;
  exclude?: RegExp;
  debug?: boolean;
  relay?: { autoStart?: boolean; port?: number; host?: string };
  overlay?:
    boolean | { initialMode?: 'collapsed' | 'expanded'; debug?: boolean };
  captureStyles?: boolean;

  // React-specific
  runtime?: DomscribeRuntimeOptions;
  capture?: DomscribeReactCaptureOptions;
}
```

### Style Capture (RFC 0001)

`captureStyles: true` enables both style-capture tiers with one flag: build-time
`styleSource` attribution in the manifest and runtime `componentStyles`
snapshots (computed-style allowlist + CSS custom properties). This powers
styling-aware agent workflows — `domscribe.query.bySource` returns the
element's resolved styles, and the `domscribe.verify.*` MCP tools can compute
per-property deltas after an edit. Off by default in v0.x.
`runtime.captureStyles` overrides the runtime tier independently.

### Runtime Options

| Option           | Type                       | Default     | Description                                                                                            |
| ---------------- | -------------------------- | ----------- | ------------------------------------------------------------------------------------------------------ |
| `phase`          | `1 \| 2`                   | `1`         | Feature phase gate (Phase 1: props/state, Phase 2: events/perf)                                        |
| `redactPII`      | `boolean`                  | `true`      | Redact sensitive values in captured data                                                               |
| `blockSelectors` | `string[]`                 | `[]`        | CSS selectors to exclude from capture                                                                  |
| `serialization`  | `SerializationConstraints` | `undefined` | Serialization bounds (maxDepth, maxArrayLength, maxTotalBytes, etc.) — see `@domscribe/runtime` README |
| `captureStyles`  | `boolean`                  | `false`     | Runtime-tier style capture (overrides the top-level flag when set)                                     |
| `styleOptions`   | `StyleCaptureOptions`      | `undefined` | Style capturer tuning (allowlist, maxCustomProperties, maxBytes)                                       |

### Capture Options

| Option              | Type                                     | Default         | Description                                                                                                                                                                       |
| ------------------- | ---------------------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `strategy`          | `'devtools' \| 'fiber' \| 'best-effort'` | `'best-effort'` | Capture strategy. `devtools` uses React DevTools hook (most reliable), `fiber` accesses Fiber tree directly (fast), `best-effort` tries multiple strategies                       |
| `maxTreeDepth`      | `number`                                 | `50`            | Maximum component tree depth to traverse                                                                                                                                          |
| `includeWrappers`   | `boolean`                                | `true`          | Include HOC/memo/forwardRef wrapper components                                                                                                                                    |
| `hookNameResolvers` | `Record<string, Record<number, string>>` | `undefined`     | Map component names to hook index to semantic name mappings. Keys are component names, values map hook index to name. Converted to `Map<string, Map<number, string>>` at runtime. |

### Hook State Extraction

The React adapter classifies hooks by inspecting the structure of each hook's `memoizedState` and applies smart extraction:

- **Effect hooks** (`useEffect`, `useLayoutEffect`) are **excluded** from captured state — they contain only internal scheduling data (`{tag, create, destroy, deps}`), not application state.
- **Memo/callback hooks** (`useMemo`, `useCallback`) return only the **cached value** — the dependency array is discarded.
- **Ref hooks** (`useRef`) are captured as `{current: value}`.
- **State/reducer hooks** (`useState`, `useReducer`) are captured as-is.

Hooks use semantic names based on their inferred type: `state_0`, `ref_0`, `memo_0`, `unknown_0`.

## Subpath Exports

- `@domscribe/react/vite` — Vite plugin with React adapter
- `@domscribe/react/webpack` — Webpack plugin with React adapter
- `@domscribe/react/auto-init` — Auto-initialization module

## Telemetry

From version 0.9.0, Domscribe sends an anonymous usage report, at most once a week, starting 7 days after a notice is shown. Run `npx domscribe telemetry off` to turn it off.
See [TELEMETRY.md](https://github.com/patchorbit/domscribe/blob/main/TELEMETRY.md) for every field and the other ways to turn it off.

---

Part of the [Domscribe](https://github.com/patchorbit/domscribe) monorepo. License: MIT.
