/**
 * Tests for the telemetry notice card
 *
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getNotice, postNotice, store } = vi.hoisted(() => ({
  getNotice: vi.fn(),
  postNotice: vi.fn(),
  store: { state: { mode: 'collapsed' }, listeners: new Set<() => void>() },
}));

vi.mock('@domscribe/relay/client', () => ({
  RelayHttpClient: vi.fn(),
  RelayWSClient: vi.fn(),
}));

vi.mock('../services/relay-service.js', () => ({
  RelayService: {
    getInstance: () => ({
      getTelemetryNotice: getNotice,
      postTelemetryNotice: postNotice,
    }),
  },
}));

vi.mock('../core/store-controller.js', () => ({
  StoreController: class {
    get state() {
      return store.state;
    }
    constructor(host: { addController(c: unknown): void }) {
      host.addController(this);
    }
    hostConnected() {
      store.listeners.add(() => undefined);
    }
    hostDisconnected() {
      // Nothing to release.
    }
  },
}));

import './ds-telemetry-notice.js';
import type { DsTelemetryNotice } from './ds-telemetry-notice.js';

describe('ds-telemetry-notice', () => {
  let visibility: DocumentVisibilityState;

  beforeEach(() => {
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visibility,
    );
    vi.stubGlobal('navigator', { ...navigator, webdriver: false });
    store.state = { mode: 'collapsed' };
    getNotice.mockReset().mockResolvedValue({ show: true, sent: false });
    postNotice.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function mount(): Promise<DsTelemetryNotice> {
    const element = document.createElement('ds-telemetry-notice');
    document.body.appendChild(element);
    await vi.waitFor(() => expect(getNotice).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    await element.updateComplete;
    return element;
  }

  const card = (element: DsTelemetryNotice) =>
    element.shadowRoot?.querySelector('[role="region"]') ?? null;
  const text = (element: DsTelemetryNotice) =>
    card(element)?.textContent?.replace(/\s+/g, ' ').trim();
  const button = (element: DsTelemetryNotice, label: string) =>
    [...(element.shadowRoot?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === label,
    );

  it('should show the notice text with Details, OK and Turn off', async () => {
    const element = await mount();

    expect(text(element)).toContain(
      'Domscribe collects anonymous usage statistics. No code, file paths, project names or IDs. Nothing has been sent yet.',
    );
    expect(card(element)?.getAttribute('aria-label')).toBeTruthy();
    expect(element.shadowRoot?.querySelector('a')?.getAttribute('href')).toBe(
      'https://domscribe.com/telemetry',
    );
    expect(button(element, 'OK')).toBeDefined();
    expect(button(element, 'Turn off')).toBeDefined();
  });

  it('should leave out "Nothing has been sent yet" after a report was sent', async () => {
    getNotice.mockResolvedValue({ show: true, sent: true });
    const element = await mount();

    expect(text(element)).toContain('project names or IDs.');
    expect(text(element)).not.toContain('Nothing has been sent');
  });

  it('should post shown once, after it renders', async () => {
    const element = await mount();
    expect(card(element)).not.toBeNull();
    expect(postNotice).toHaveBeenCalledTimes(1);
    expect(postNotice).toHaveBeenCalledWith('shown');

    element.requestUpdate();
    await element.updateComplete;
    expect(postNotice).toHaveBeenCalledTimes(1);
  });

  it('should wait for the page to be visible before posting shown', async () => {
    visibility = 'hidden';
    const element = await mount();
    expect(card(element)).not.toBeNull();
    expect(postNotice).not.toHaveBeenCalled();

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(postNotice).toHaveBeenCalledTimes(1);
    expect(postNotice).toHaveBeenCalledWith('shown');
  });

  it.each([
    [
      'was closed',
      async (element: DsTelemetryNotice) => {
        button(element, 'OK')?.click();
        await element.updateComplete;
      },
    ],
    [
      'is hidden while capturing',
      async () => {
        store.state = { mode: 'capturing' };
      },
    ],
  ])(
    'should not post shown when the page becomes visible but the card %s',
    async (_name, hideCard) => {
      visibility = 'hidden';
      const element = await mount();
      await hideCard(element);

      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));

      expect(postNotice).not.toHaveBeenCalled();
    },
  );

  it('should post shown when capturing ends, if the page became visible during it', async () => {
    visibility = 'hidden';
    const element = await mount();
    store.state = { mode: 'capturing' };
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));

    store.state = { mode: 'collapsed' };
    element.requestUpdate();
    await element.updateComplete;

    expect(card(element)).not.toBeNull();
    expect(postNotice).toHaveBeenCalledTimes(1);
    expect(postNotice).toHaveBeenCalledWith('shown');
  });

  it('should not show a card or ask the relay in an automated browser', async () => {
    vi.stubGlobal('navigator', { ...navigator, webdriver: true });
    const element = document.createElement('ds-telemetry-notice');
    document.body.appendChild(element);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await element.updateComplete;

    expect(getNotice).not.toHaveBeenCalled();
    expect(postNotice).not.toHaveBeenCalled();
    expect(card(element)).toBeNull();
  });

  it('should show nothing when the relay says not to', async () => {
    getNotice.mockResolvedValue({ show: false, sent: false });
    const element = await mount();

    expect(card(element)).toBeNull();
    expect(postNotice).not.toHaveBeenCalled();
  });

  it('should only close on OK', async () => {
    const element = await mount();
    button(element, 'OK')?.click();
    await element.updateComplete;

    expect(card(element)).toBeNull();
    expect(postNotice).not.toHaveBeenCalledWith('off');
  });

  it('should post off, then say telemetry is off', async () => {
    const element = await mount();
    button(element, 'Turn off')?.click();
    await vi.waitFor(() =>
      expect(text(element)).toContain('Telemetry is off.'),
    );

    expect(postNotice).toHaveBeenCalledWith('off');
    expect(text(element)).not.toContain('could not');
  });

  it('should say it could not turn telemetry off, and give the command', async () => {
    postNotice.mockImplementation(async (action: string) => action !== 'off');
    const element = await mount();
    button(element, 'Turn off')?.click();
    await vi.waitFor(() => expect(text(element)).toContain('Could not turn'));

    expect(text(element)).toContain('npx domscribe telemetry off');
    expect(text(element)).not.toContain('Telemetry is off.');
  });

  it('should not draw the card while capturing', async () => {
    store.state = { mode: 'capturing' };
    const element = await mount();

    expect(card(element)).toBeNull();
    expect(postNotice).not.toHaveBeenCalled();
  });

  it('should not take focus', async () => {
    const element = await mount();
    expect(element.shadowRoot?.activeElement).toBeNull();
    expect(document.activeElement).not.toBe(element);
  });
});
