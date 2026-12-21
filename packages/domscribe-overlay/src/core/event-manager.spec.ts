/**
 * @vitest-environment happy-dom
 */
import { EventManager } from './event-manager.js';
import { OverlayStore } from './overlay-store.js';

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

describe('EventManager global shortcuts', () => {
  let store: OverlayStore;

  // Global shortcuts are bound once per page, as in initOverlay().
  beforeAll(() => {
    store = OverlayStore.getInstance();
    EventManager.getInstance().initGlobalShortcuts();
  });

  beforeEach(() => {
    press({ key: 'Escape' });
    store.setMode('collapsed');
  });

  it.each(['collapsed', 'expanded'] as const)(
    'should enter capture mode on Ctrl+Shift+E when %s',
    (mode) => {
      store.setMode(mode);

      const event = press({ key: 'E', ctrlKey: true, shiftKey: true });

      expect(store.getState().mode).toBe('capturing');
      expect(event.defaultPrevented).toBe(true);
    },
  );

  it('should leave capture mode on Escape after the shortcut', () => {
    press({ key: 'E', ctrlKey: true, shiftKey: true });

    press({ key: 'Escape' });

    expect(store.getState().mode).not.toBe('capturing');
  });

  it('should ignore E without both modifiers', () => {
    press({ key: 'e' });
    press({ key: 'e', ctrlKey: true });

    expect(store.getState().mode).toBe('collapsed');
  });
});
