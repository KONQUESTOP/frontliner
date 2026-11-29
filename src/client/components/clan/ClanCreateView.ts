import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, LitElement } from "lit";
import { customElement, state } from "lit/decorators.js";
import { createClan } from "../../ClanApi";
import {
  TEST_CLAN_DESCRIPTION_MAX,
  TEST_CLAN_NAME_MAX,
  TEST_CLAN_NAME_MIN,
} from "../../clans/test/TestClanStore";
import { lastUserMeResponse } from "../../UserMeBroadcast";
import { translateText } from "../../Utils";
import {
  MAX_CLAN_TAG_LENGTH,
  MIN_CLAN_TAG_LENGTH,
  validateClanTag,
} from "../../validations/username";
import {
  renderVerificationChecklist,
  verificationOf,
} from "../../Verification";
import { showToast } from "./ClanShared";

const inputClass =
  "w-full px-4 py-3 bg-white/5 border border-white/10 rounded-xl text-white placeholder-white/20 focus:outline-none focus:ring-2 focus:ring-malibu-blue/50 focus:border-malibu-blue/50 transition-all font-medium hover:bg-white/10 text-sm";
const labelClass =
  "block text-[10px] font-bold text-white/40 uppercase tracking-wider mb-2";

// Form for founding a clan. Raises `clan-created` with the new clan's tag; the
// founder is its leader.
@customElement("clan-create-view")
export class ClanCreateView extends LitElement {
  createRenderRoot() {
    return this;
  }

  @state() private tag = "";
  @state() private name = "";
  @state() private description = "";
  @state() private isOpen = true;
  @state() private touched = false;
  @state() private submitting = false;
  @state() private serverError = "";
  // The signed-in account, for the verified-only lock. The edge refuses an
  // unverified founder anyway (403 not_verified); this explains why first.
  @state() private userMe: UserMeResponse | false | null =
    lastUserMeResponse()?.response ?? null;

  private readonly onUserMe = (e: Event) => {
    this.userMe = (e as CustomEvent<UserMeResponse | false>).detail;
  };

  connectedCallback() {
    super.connectedCallback();
    this.userMe = lastUserMeResponse()?.response ?? this.userMe;
    document.addEventListener("userMeResponse", this.onUserMe);
  }

  disconnectedCallback() {
    document.removeEventListener("userMeResponse", this.onUserMe);
    super.disconnectedCallback();
  }

  private tagError(): string {
    if (this.tag.length === 0) return translateText("test_clans.tag_required");
    return validateClanTag(this.tag).error ?? "";
  }

  private nameError(): string {
    const n = this.name.trim().length;
    if (n < TEST_CLAN_NAME_MIN || n > TEST_CLAN_NAME_MAX) {
      return translateText("test_clans.error_name_invalid");
    }
    return "";
  }

  private async submit(e: Event) {
    e.preventDefault();
    this.touched = true;
    this.serverError = "";
    if (this.tagError() || this.nameError() || this.submitting) return;
    this.submitting = true;
    try {
      const res = await createClan({
        tag: this.tag,
        name: this.name,
        description: this.description,
        isOpen: this.isOpen,
      });
      if ("error" in res) {
        this.serverError = translateText(res.error);
        return;
      }
      showToast(
        translateText("test_clans.created", { tag: res.tag, name: res.name }),
        "green",
      );
      this.dispatchEvent(
        new CustomEvent("clan-created", {
          detail: { tag: res.tag },
          bubbles: true,
          composed: true,
        }),
      );
    } finally {
      this.submitting = false;
    }
  }

  private fieldError(msg: string) {
    return this.touched && msg
      ? html`<p class="text-red-400 text-xs mt-2" data-field-error>${msg}</p>`
      : "";
  }

  // Shown instead of the form while the account isn't verified. Only when
  // the edge sends verification; otherwise the server decides on submit.
  private renderLocked() {
    const verification = verificationOf(this.userMe);
    if (verification === null || verification.verified) return null;
    return html`<div
      data-clan-create-locked
      class="bg-white/5 rounded-2xl border border-white/10 p-6 space-y-4"
    >
      <h3 class="text-white text-base font-bold">
        ${translateText("verification.locked_clan_title")}
      </h3>
      <p class="text-white/60 text-sm">
        ${translateText("verification.locked_clan_create")}
      </p>
      ${renderVerificationChecklist(verification)}
    </div>`;
  }

  render() {
    const locked = this.renderLocked();
    if (locked !== null) return locked;
    const tagError = this.tagError();
    const nameError = this.nameError();
    return html`
      <form
        data-clan-create
        class="bg-white/5 rounded-2xl border border-white/10 p-6 space-y-5"
        @submit=${(e: Event) => void this.submit(e)}
        novalidate
      >
        <p class="text-white/50 text-sm">
          ${translateText("test_clans.create_intro")}
        </p>
        <div>
          <label class=${labelClass} for="clan-create-tag"
            >${translateText("test_clans.tag_label")}</label
          >
          <input
            id="clan-create-tag"
            name="tag"
            type="text"
            autocomplete="off"
            .value=${this.tag}
            @input=${(e: Event) => {
              // Letters and digits only; shown the way games show tags.
              const v = (e.target as HTMLInputElement).value
                .replace(/[^a-zA-Z0-9]/g, "")
                .toUpperCase()
                .slice(0, MAX_CLAN_TAG_LENGTH);
              (e.target as HTMLInputElement).value = v;
              this.tag = v;
              this.serverError = "";
            }}
            maxlength=${MAX_CLAN_TAG_LENGTH}
            placeholder="FRL"
            class="${inputClass} uppercase tracking-widest"
          />
          <p class="text-white/40 text-xs mt-2">
            ${translateText("test_clans.tag_hint", {
              min: MIN_CLAN_TAG_LENGTH,
              max: MAX_CLAN_TAG_LENGTH,
            })}
          </p>
          ${this.fieldError(tagError)}
        </div>
        <div>
          <label class=${labelClass} for="clan-create-name"
            >${translateText("clan_modal.clan_name")}</label
          >
          <input
            id="clan-create-name"
            name="name"
            type="text"
            autocomplete="off"
            .value=${this.name}
            @input=${(e: Event) => {
              this.name = (e.target as HTMLInputElement).value;
              this.serverError = "";
            }}
            maxlength=${TEST_CLAN_NAME_MAX}
            class=${inputClass}
          />
          ${this.fieldError(nameError)}
        </div>
        <div>
          <label class=${labelClass} for="clan-create-description"
            >${translateText("clan_modal.description")}</label
          >
          <textarea
            id="clan-create-description"
            name="description"
            .value=${this.description}
            @input=${(e: Event) =>
              (this.description = (e.target as HTMLTextAreaElement).value)}
            maxlength=${TEST_CLAN_DESCRIPTION_MAX}
            rows="3"
            class="${inputClass} resize-none"
          ></textarea>
        </div>
        <fieldset>
          <legend class=${labelClass}>
            ${translateText("test_clans.join_policy")}
          </legend>
          <div class="grid grid-cols-2 gap-3">
            ${this.policyOption(true, "clan_modal.open", "test_clans.open_hint")}
            ${this.policyOption(
              false,
              "clan_modal.invite_only",
              "test_clans.request_hint",
            )}
          </div>
        </fieldset>
        ${
          this.serverError
            ? html`<p
                class="text-red-400 text-sm font-medium"
                role="alert"
                data-create-error
              >
                ${this.serverError}
              </p>`
            : ""
        }
        <button
          type="submit"
          data-create-submit
          ?disabled=${this.submitting}
          class="w-full px-6 py-3 text-sm font-bold text-white uppercase tracking-wider bg-malibu-blue hover:bg-aquarius active:bg-malibu-blue/80 rounded-xl transition-all disabled:opacity-50"
        >
          ${translateText("test_clans.create_submit")}
        </button>
      </form>
    `;
  }

  private policyOption(open: boolean, labelKey: string, hintKey: string) {
    const selected = this.isOpen === open;
    return html`<button
      type="button"
      data-policy=${open ? "open" : "request"}
      aria-pressed=${selected}
      @click=${() => (this.isOpen = open)}
      class="text-left p-3 rounded-xl border transition-all ${
        selected
          ? "bg-malibu-blue/15 border-malibu-blue/50"
          : "bg-white/5 border-white/10 hover:bg-white/10"
      }"
    >
      <div class="text-white text-sm font-bold">${translateText(labelKey)}</div>
      <div class="text-white/40 text-xs mt-1">${translateText(hintKey)}</div>
    </button>`;
  }
}
