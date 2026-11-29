// "Host panel 🔒": the admin's button that unlocks the tournament host and
// organiser controls with the host password (HostSession.ts), and the Lock
// button once they are open. Rendered only for admins; the server checks the
// host session on every host action anyway.

import { css, html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { getCurrentLanguage, translateText } from "../Translate";
import {
  hostEvents,
  hostState,
  HostUnlockError,
  loadHostStatus,
  lockHostPanel,
  unlockHostPanel,
} from "./HostSession";

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`host_lock.${key}`, params);

function fmtClock(ms: number): string {
  try {
    return new Intl.DateTimeFormat(getCurrentLanguage(), {
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleTimeString();
  }
}

export function hostUnlockErrorText(e: unknown): string {
  if (!(e instanceof HostUnlockError)) return t("error");
  switch (e.code) {
    case "bad_password":
      return e.remaining !== null
        ? t("wrong_password_left", { n: e.remaining })
        : t("wrong_password");
    case "host_unlock_locked":
      return e.retryAt !== null
        ? t("locked_until", { time: fmtClock(e.retryAt) })
        : t("locked_out");
    case "host_password_not_configured":
      return t("not_configured");
    case "network":
      return t("network");
    default:
      return t("error");
  }
}

@customElement("host-panel-lock")
export class HostPanelLock extends LitElement {
  @state() private unlocked = hostState().unlocked;
  @state() private prompting = false;
  @state() private show = false;
  @state() private busy = false;
  @state() private error: string | null = null;

  private readonly onChange = () => {
    this.unlocked = hostState().unlocked;
    if (this.unlocked) this.prompting = false;
  };

  connectedCallback() {
    super.connectedCallback();
    hostEvents.addEventListener("change", this.onChange);
    void loadHostStatus().then(this.onChange);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    hostEvents.removeEventListener("change", this.onChange);
  }

  private async submit(e: Event) {
    e.preventDefault();
    if (this.busy) return;
    const form = e.target as HTMLFormElement;
    const input = form.querySelector("input") as HTMLInputElement | null;
    const password = input?.value ?? "";
    if (!password) return;
    this.busy = true;
    this.error = null;
    try {
      await unlockHostPanel(password);
      this.show = false;
    } catch (err) {
      this.error = hostUnlockErrorText(err);
    } finally {
      // Never keep the password in the page longer than the request.
      if (input) input.value = "";
      this.busy = false;
    }
  }

  private async lock() {
    if (this.busy) return;
    this.busy = true;
    await lockHostPanel();
    this.busy = false;
  }

  render() {
    if (this.unlocked) {
      return html`<div class="row" data-host-unlocked>
        <span class="state">${t("unlocked")}</span>
        <button
          class="btn"
          data-host-lock
          ?disabled=${this.busy}
          @click=${() => void this.lock()}
        >
          ${t("lock")}
        </button>
      </div>`;
    }
    if (!this.prompting) {
      return html`<button
        class="btn"
        data-host-unlock-open
        @click=${() => {
          this.prompting = true;
          this.error = null;
          void this.updateComplete.then(() =>
            (
              this.renderRoot.querySelector("input") as HTMLInputElement | null
            )?.focus(),
          );
        }}
      >
        ${t("button")}
      </button>`;
    }
    return html`<form
      class="prompt"
      data-host-unlock-form
      @submit=${(e: Event) => void this.submit(e)}
    >
      <label class="field">
        <span class="sr">${t("password")}</span>
        <input
          type=${this.show ? "text" : "password"}
          name="host-password"
          autocomplete="current-password"
          maxlength="1024"
          placeholder=${t("password")}
          aria-label=${t("password")}
          ?disabled=${this.busy}
        />
      </label>
      <button
        type="button"
        class="btn ghost"
        aria-pressed=${this.show}
        @click=${() => (this.show = !this.show)}
      >
        ${this.show ? t("hide") : t("show")}
      </button>
      <button class="btn pri" type="submit" ?disabled=${this.busy}>
        ${t("unlock")}
      </button>
      <button
        type="button"
        class="btn ghost"
        @click=${() => {
          this.prompting = false;
          this.show = false;
          this.error = null;
        }}
      >
        ${t("cancel")}
      </button>
      ${
        this.error
          ? html`<p class="err" role="alert" data-host-unlock-error>
              ${this.error}
            </p>`
          : nothing
      }
    </form>`;
  }

  static styles = css`
    :host {
      display: inline-block;
      color: rgb(255 255 255 / 0.92);
      font-family: inherit;
    }
    * {
      box-sizing: border-box;
    }
    .row,
    .prompt {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .state {
      font-size: 12px;
      font-weight: 700;
      color: #86efac;
    }
    .btn {
      font: inherit;
      font-size: 13px;
      font-weight: 700;
      color: inherit;
      cursor: pointer;
      padding: 6px 12px;
      border-radius: 10px;
      border: 1px solid rgb(255 255 255 / 0.18);
      background: rgb(255 255 255 / 0.06);
    }
    .btn:hover:not(:disabled) {
      background: rgb(255 255 255 / 0.12);
    }
    .btn:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .btn.pri {
      border-color: rgb(63 169 245 / 0.6);
      background: rgb(63 169 245 / 0.22);
    }
    .btn.ghost {
      background: transparent;
    }
    input {
      font: inherit;
      font-size: 13px;
      color: inherit;
      width: min(240px, 60vw);
      padding: 6px 10px;
      border-radius: 10px;
      border: 1px solid rgb(255 255 255 / 0.2);
      background: rgb(0 0 0 / 0.35);
    }
    .sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
    .err {
      flex-basis: 100%;
      margin: 0;
      font-size: 12.5px;
      color: #fca5a5;
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "host-panel-lock": HostPanelLock;
  }
}
