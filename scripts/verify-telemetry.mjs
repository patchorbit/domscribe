#!/usr/bin/env node
/**
 * Check telemetry end to end with the built CLI and relay.
 *
 * Build first; this checks `dist/packages`, not the TypeScript sources:
 *   pnpm exec nx run-many -t build --exclude domscribe-test-fixtures
 *   node scripts/verify-telemetry.mjs
 *
 * All reports go to a server in this process. The user's own settings and the
 * real collector are never used.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  startOwnedProcess,
  stopOwnedProcess,
} from './fixtures/replay-process.mjs';

const BUILD_HINT =
  'Run: pnpm exec nx run-many -t build --exclude domscribe-test-fixtures';
const DAY_MS = 86_400_000;
const START_TIMEOUT_MS = 20_000;
/** How long to wait before deciding that no request is coming. */
const QUIET_MS = 3_000;
const MAX_SLOWDOWN_MS = 1_000;
const TIMED_STARTS = 5;
/** Appears in the project's name, path and annotation, so must not be sent. */
const SECRET = 'acme-secret-project';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = realpathSync(
  mkdtempSync(join(tmpdir(), 'domscribe-telemetry-')),
);
const modules = join(temporary, 'node_modules');
const running = new Set();

// Runs after success, failure and Ctrl+C alike.
process.on('exit', () => {
  for (const child of running) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // It has already exited.
    }
  }
  rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
});
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

/** Copy a built package, so that nothing can resolve to workspace sources. */
function installBuilt(name) {
  const target = join(modules, name);
  if (existsSync(target)) return;
  const directory = `domscribe-${name === 'domscribe' ? 'cli' : name.slice('@domscribe/'.length)}`;
  const built = join(workspace, 'dist/packages', directory);
  assert(
    existsSync(join(built, 'package.json')),
    `${name} is not built. ${BUILD_HINT}`,
  );
  cpSync(built, target, { recursive: true });

  const manifest = JSON.parse(
    readFileSync(join(target, 'package.json'), 'utf8'),
  );
  // `sync-dist` fixes these. Building the whole repository runs it, but building
  // one package leaves its exports pointing at the sources.
  assert(
    !JSON.stringify(manifest.exports ?? {}).includes('./src/'),
    `${name} exports its sources. ${BUILD_HINT}`,
  );
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    if (dependency.startsWith('@domscribe/')) {
      installBuilt(dependency);
      continue;
    }
    const link = join(target, 'node_modules', dependency);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(
      realpathSync(
        join(workspace, 'packages', directory, 'node_modules', dependency),
      ),
      link,
      'junction',
    );
  }
}
installBuilt('domscribe');

const importBuilt = (path) => import(pathToFileURL(join(modules, path)).href);
const { TelemetryReportSchema } = await importBuilt('@domscribe/core/index.js');
const { TELEMETRY_OFF_VARIABLES } = await importBuilt(
  '@domscribe/relay/telemetry/settings.js',
);
const { NOTICE_VERSION } = await importBuilt(
  '@domscribe/relay/telemetry/telemetry.js',
);

/** The collector's stand-in. `answers: false` accepts a request and hangs. */
const collector = { requests: [], answers: true };
const server = createServer(async (request, response) => {
  let body = '';
  try {
    for await (const chunk of request) body += chunk;
  } catch {
    return; // The relay was stopped.
  }
  collector.requests.push({
    method: request.method,
    type: request.headers['content-type'],
    body,
  });
  if (collector.answers) response.writeHead(204).end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const endpoint = `http://127.0.0.1:${server.address().port}/v1/report`;

/** A new project and an empty config directory. */
function createHome(name) {
  const home = join(temporary, name);
  const project = join(home, SECRET);
  mkdirSync(join(project, '.domscribe'), { recursive: true });
  mkdirSync(join(home, 'domscribe'));
  writeFileSync(
    join(project, 'package.json'),
    JSON.stringify({ name: SECRET, dependencies: { react: '19.0.0' } }),
  );

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    APPDATA: home,
    DOMSCRIBE_TELEMETRY_ENDPOINT: endpoint,
  };
  for (const variable of TELEMETRY_OFF_VARIABLES) delete env[variable];
  delete env.DOMSCRIBE_TELEMETRY_DELAY_MS;
  return { project, env, stateFile: join(home, 'domscribe/telemetry.json') };
}

/** Run `domscribe serve` and wait until the relay is healthy. */
async function serve({ project, env }, extraEnv = {}) {
  const startedAt = performance.now();
  const child = startOwnedProcess(
    process.execPath,
    [join(modules, 'domscribe/bin/domscribe.js'), 'serve'],
    {
      cwd: project,
      env: { ...env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  running.add(child);
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));

  const stop = async () => {
    await stopOwnedProcess(child);
    running.delete(child);
  };
  while (performance.now() - startedAt < START_TIMEOUT_MS) {
    assert.equal(child.exitCode, null, `domscribe serve exited:\n${output}`);
    const url = await findHealthyRelay(project);
    if (url) return { url, stop, readyMs: performance.now() - startedAt };
    await sleep(10);
  }
  throw new Error(`domscribe serve did not become healthy:\n${output}`);
}

/** The relay's URL, or `undefined` while it is not healthy. */
async function findHealthyRelay(project) {
  try {
    const { host, port } = JSON.parse(
      readFileSync(join(project, '.domscribe/relay.lock'), 'utf8'),
    );
    const url = `http://${host}:${port}`;
    const response = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(MAX_SLOWDOWN_MS),
    });
    return (await response.json()).status === 'healthy' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** A home where the relay itself has counted one annotation. */
async function createUsedHome(name, { noticeDaysAgo } = {}) {
  const home = createHome(name);
  if (noticeDaysAgo !== undefined) {
    const shownAt = new Date(Date.now() - noticeDaysAgo * DAY_MS);
    writeFileSync(
      home.stateFile,
      JSON.stringify({
        schema: 1,
        notice: {
          version: NOTICE_VERSION,
          terminalShownAt: shownAt.toISOString(),
        },
        pending: {
          days: [],
          frameworks: [],
          bundlers: [],
          agents: [],
          created: 0,
          resolved: 0,
        },
      }),
    );
  }

  const relay = await serve(home);
  const response = await fetch(`${relay.url}/api/v1/annotations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'element-click',
      interaction: {
        type: 'element-annotation',
        selectedElement: { tagName: 'button', selector: `#${SECRET}` },
      },
      context: {
        pageUrl: `http://localhost:3000/${SECRET}`,
        pageTitle: SECRET,
        viewport: { width: 1280, height: 720 },
        userAgent: SECRET,
        userMessage: SECRET,
      },
    }),
  });
  assert.equal(response.status, 201, await response.text());
  await relay.stop();
  assert.equal(
    JSON.parse(readFileSync(home.stateFile, 'utf8')).pending.created,
    1,
    'The relay did not count the annotation',
  );
  return home;
}

/** Start a relay that checks at once, and return the requests it makes. */
async function requestsFrom(home, extraEnv = {}) {
  collector.requests = [];
  const relay = await serve(home, {
    DOMSCRIBE_TELEMETRY_DELAY_MS: '0',
    ...extraEnv,
  });
  await sleep(QUIET_MS);
  await relay.stop();
  return collector.requests;
}

async function waitForRequest() {
  const deadline = performance.now() + QUIET_MS;
  while (collector.requests.length === 0) {
    assert(performance.now() < deadline, 'The relay sent no report');
    await sleep(10);
  }
}

const median = (values) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

const checks = {
  async 'sends one valid report, 8 days after the notice'() {
    const home = await createUsedHome('due', { noticeDaysAgo: 8 });

    const requests = await requestsFrom(home);

    assert.equal(requests.length, 1, 'Expected exactly one request');
    const [{ method, type, body }] = requests;
    assert.equal(method, 'POST');
    assert.equal(type, 'application/json');
    assert(!body.includes(SECRET), `The report has project data: ${body}`);
    const report = TelemetryReportSchema.parse(JSON.parse(body));
    assert.deepEqual(report.frameworks, ['react']);
    assert.equal(report.annotationsCreated, '1-5');
    assert.equal(report.firstReportEver, true);
    assert.deepEqual(
      await requestsFrom(home),
      [],
      'A second relay reported again in the same week',
    );
  },

  async 'sends nothing if the notice was never shown'() {
    const home = await createUsedHome('no-notice');

    assert.deepEqual(await requestsFrom(home), []);
  },

  async 'sends nothing with DO_NOT_TRACK=1'() {
    const home = await createUsedHome('do-not-track', { noticeDaysAgo: 8 });

    assert.deepEqual(await requestsFrom(home, { DO_NOT_TRACK: '1' }), []);
  },

  async 'starts as fast when the endpoint never answers'() {
    const home = await createUsedHome('slow', { noticeDaysAgo: 8 });
    const dueState = readFileSync(home.stateFile);
    collector.answers = false;

    const times = { off: [], slow: [] };
    for (let i = 0; i < TIMED_STARTS; i++) {
      const off = await serve(home, { DOMSCRIBE_TELEMETRY: '0' });
      times.off.push(off.readyMs);
      await off.stop();

      writeFileSync(home.stateFile, dueState);
      collector.requests = [];
      const slow = await serve(home, { DOMSCRIBE_TELEMETRY_DELAY_MS: '0' });
      times.slow.push(slow.readyMs);
      await waitForRequest();
      assert(
        await findHealthyRelay(home.project),
        'The relay stopped answering while it waited for the endpoint',
      );
      await slow.stop();
    }

    const off = median(times.off);
    const slow = median(times.slow);
    const summary = `${Math.round(slow)} ms, or ${Math.round(off)} ms with telemetry off`;
    assert(slow - off < MAX_SLOWDOWN_MS, `Healthy after ${summary}`);
    console.log(`  healthy after ${summary} (medians of ${TIMED_STARTS})`);
  },
};

let failed = 0;
for (const [name, check] of Object.entries(checks)) {
  try {
    await check();
    console.log(`ok - ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAILED - ${name}\n${error.stack}`);
  }
}
const total = Object.keys(checks).length;
console.log(
  failed ? `${failed} of ${total} checks failed` : `${total} checks passed`,
);
process.exit(failed ? 1 : 0);
