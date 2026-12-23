/**
 * DsTelemetryNotice - One-time notice about anonymous usage statistics
 *
 * Shown once per notice version, only to a person who can see it. The relay
 * starts the 7-day clock when told the card was shown, so this posts `shown`
 * only after the card has rendered in a visible page. Never shown in
 * automated browsers, while capturing, or if the relay cannot be reached.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { StoreController } from '../core/store-controller.js';
import { RelayService } from '../services/relay-service.js';
import { themeStyles } from '../styles/theme.js';

const DETAILS_URL = 'https://domscribe.com/telemetry';
const OFF_COMMAND = 'npx domscribe telemetry off';

type Phase = 'hidden' | 'asking' | 'off' | 'off-failed';

/**
 * Telemetry notice card
 *
 * @element ds-telemetry-notice
 */
@customElement('ds-telemetry-notice')
export class DsTelemetryNotice extends LitElement {
  private storeController = new StoreController(this);

  @state() private phase: Phase = 'hidden';
  @state() private sent = false;
  private reportedShown = false;

  static override styles = [
    themeStyles,
    css`
      :host {
        display: block;
      }

      .card {
        position: fixed;
        bottom: var(--ds-space-lg);
        left: var(--ds-space-lg);
        z-index: var(--ds-z-overlay);
        display: flex;
        flex-direction: column;
        gap: var(--ds-space-md);
        max-width: 340px;
        padding: var(--ds-space-lg);
        background: var(--ds-bg-primary);
        border: 1px solid var(--ds-border-primary);
        border-radius: var(--ds-radius-md);
        box-shadow: var(--ds-shadow-lg);
        font-family: var(--ds-font-family);
        font-size: var(--ds-font-size-sm);
        line-height: var(--ds-line-height);
        color: var(--ds-text-primary);
        pointer-events: auto;
      }

      p {
        margin: 0;
      }

      a {
        color: var(--ds-text-accent);
      }

      code {
        font-family: var(--ds-font-mono);
        font-size: var(--ds-font-size-xs);
        padding: 0 var(--ds-space-xs);
        background: var(--ds-bg-tertiary);
        border-radius: var(--ds-radius-sm);
      }

      .actions {
        display: flex;
        align-items: center;
        gap: var(--ds-space-sm);
      }

      button {
        padding: var(--ds-space-xs) var(--ds-space-md);
        font: inherit;
        color: var(--ds-text-primary);
        background: var(--ds-bg-secondary);
        border: 1px solid var(--ds-border-primary);
        border-radius: var(--ds-radius-sm);
        cursor: pointer;
        transition: background var(--ds-transition-fast);
      }

      button:hover {
        background: var(--ds-bg-hover);
      }

      button.primary {
        color: var(--ds-neutral-950);
        background: var(--ds-brand-primary);
        border-color: var(--ds-brand-primary);
      }

      button.primary:hover {
        background: var(--ds-brand-light);
      }

      a:focus-visible,
      button:focus-visible {
        outline: 2px solid var(--ds-border-focus);
        outline-offset: 2px;
      }
    `,
  ];

  override connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  override disconnectedCallback() {
    document.removeEventListener('visibilitychange', this.reportWhenVisible);
    super.disconnectedCallback();
  }

  private async load() {
    // Automated browsers are not people. Do not even ask the relay.
    if (navigator.webdriver) return;

    const notice = await RelayService.getInstance().getTelemetryNotice();
    if (!notice.show || !this.isConnected) return;

    this.sent = notice.sent;
    this.phase = 'asking';
  }

  /** Runs after each render, so `shown` is posted only once the card is drawn. */
  override updated() {
    this.reportWhenVisible();
  }

  /** The picker takes the whole screen, so the card must not be in it. */
  private isCardHidden() {
    return (
      this.phase === 'hidden' || this.storeController.state.mode === 'capturing'
    );
  }

  /**
   * The 7-day clock starts only once a person can see the card. It may have
   * been closed or hidden while this waited for the page to be visible.
   */
  private reportWhenVisible = () => {
    if (this.reportedShown || this.isCardHidden()) return;
    if (document.visibilityState !== 'visible') {
      document.addEventListener('visibilitychange', this.reportWhenVisible, {
        once: true,
      });
      return;
    }
    this.reportedShown = true;
    void RelayService.getInstance().postTelemetryNotice('shown');
  };

  private close() {
    this.phase = 'hidden';
  }

  private async turnOff() {
    const turnedOff =
      await RelayService.getInstance().postTelemetryNotice('off');
    this.phase = turnedOff ? 'off' : 'off-failed';
  }

  override render() {
    if (this.isCardHidden()) return nothing;

    return html`
      <section class="card" role="region" aria-label="Domscribe telemetry">
        ${this.renderBody()}
      </section>
    `;
  }

  private renderBody() {
    if (this.phase === 'off') {
      return html`
        <p role="status">Telemetry is off.</p>
        <div class="actions">
          <button class="primary" @click=${this.close}>OK</button>
        </div>
      `;
    }

    if (this.phase === 'off-failed') {
      return html`
        <p role="alert">
          Could not turn telemetry off. Run <code>${OFF_COMMAND}</code> instead.
        </p>
        <div class="actions">
          <button class="primary" @click=${this.close}>OK</button>
        </div>
      `;
    }

    return html`
      <p>
        Domscribe collects anonymous usage statistics. No code, file paths,
        project names or
        IDs.${this.sent ? nothing : ' Nothing has been sent yet.'}
      </p>
      <div class="actions">
        <a href=${DETAILS_URL} target="_blank" rel="noopener noreferrer"
          >Details</a
        >
        <button class="primary" @click=${this.close}>OK</button>
        <button @click=${this.turnOff}>Turn off</button>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ds-telemetry-notice': DsTelemetryNotice;
  }
}
