/*
 * lutron-fader-tile
 * Compact, tile-styled companion to lutron-fader-card.
 * Two sliders: target brightness and fade time (0 to 60 min).
 * Releasing the brightness slider starts the fade (light.turn_on / turn_off with transition),
 * the same service call lutron-fader-card makes, so the lutron_fader backend handles it.
 *
 * type: custom:lutron-fader-tile
 * entity: light.living_room_floor_lamp
 * name: Floor Lamp            (optional)
 * icon: mdi:floor-lamp        (optional)
 * default_fade: 0             (optional, seconds; used until the user moves the fade slider)
 * fade_sensor: sensor.x_fade  (optional; defaults to sensor.<light object id>_fade if it exists)
 */

const VERSION = "1.0.1";

// Non-linear fade steps in seconds: fine control at the short end, max 60 minutes.
const FADE_STEPS = [
  0, 2, 5, 10, 15, 20, 30, 45,
  60, 90, 120, 180, 240, 300, 420, 600,
  900, 1200, 1500, 1800, 2400, 3000, 3600,
];

function fmtDuration(s) {
  if (s <= 0) return "Instant";
  const m = Math.floor(s / 60);
  const sec = s % 60;
  if (m === 0) return `${sec}s`;
  if (m === 60) return "60 min";
  return sec ? `${m}m ${sec}s` : `${m} min`;
}

function fmtClock(s) {
  s = Math.max(0, Math.round(s));
  const m = Math.floor(s / 60);
  const sec = String(s % 60).padStart(2, "0");
  return `${m}:${sec}`;
}

function store(key, val) {
  try {
    if (val === undefined) return window.localStorage.getItem(key);
    window.localStorage.setItem(key, String(val));
  } catch (e) {
    return null;
  }
  return null;
}

class LutronFaderTile extends HTMLElement {
  static getStubConfig(hass) {
    const light = Object.keys(hass.states).find((e) => e.startsWith("light."));
    return { entity: light || "light.example" };
  }

  setConfig(config) {
    if (!config || !config.entity || !config.entity.startsWith("light.")) {
      throw new Error("lutron-fader-tile: 'entity' must be a light.* entity");
    }
    this._config = { default_fade: 0, ...config };
    const saved = parseInt(store(`lutron-fader-tile:${config.entity}:fade`), 10);
    this._fadeIdx = Number.isFinite(saved) ? saved : this._nearestIdx(this._config.default_fade);
    this._fadeIdx = Math.min(Math.max(this._fadeIdx, 0), FADE_STEPS.length - 1);
    this._dragB = null; // brightness % while dragging
    this._built = false;
    if (this.shadowRoot) this.shadowRoot.innerHTML = "";
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) this._build();
    this._update();
  }

  getCardSize() {
    return 3;
  }

  // Sections view: half width, three rows (header plus two sliders).
  getGridOptions() {
    return { columns: 6, rows: 3, min_columns: 6, min_rows: 3 };
  }

  connectedCallback() {
    this._tick = setInterval(() => this._updateStatus(), 1000);
  }

  disconnectedCallback() {
    clearInterval(this._tick);
  }

  _nearestIdx(sec) {
    let best = 0;
    FADE_STEPS.forEach((v, i) => {
      if (Math.abs(v - sec) < Math.abs(FADE_STEPS[best] - sec)) best = i;
    });
    return best;
  }

  get _stateObj() {
    return this._hass && this._hass.states[this._config.entity];
  }

  get _fadeSensor() {
    const id = this._config.fade_sensor || `sensor.${this._config.entity.split(".")[1]}_fade`;
    return this._hass && this._hass.states[id];
  }

  get _fadeSeconds() {
    return FADE_STEPS[this._fadeIdx];
  }

  _build() {
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; height: 100%; }
        ha-card {
          height: 100%; box-sizing: border-box; padding: 10px;
          display: flex; flex-direction: column; gap: 8px;
          --lft-color: var(--state-light-on-color, #f4c344);
        }
        .head { display: flex; align-items: center; gap: 10px; min-height: 36px; }
        .icon {
          width: 36px; height: 36px; flex: none; border-radius: 50%;
          display: flex; align-items: center; justify-content: center; cursor: pointer;
          background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.08);
          color: var(--state-icon-color, var(--secondary-text-color));
          transition: background 180ms, color 180ms;
        }
        .on .icon { background: color-mix(in srgb, var(--lft-color) 20%, transparent); color: var(--lft-color); }
        .text { min-width: 0; flex: 1; cursor: pointer; }
        .name { font-weight: 500; font-size: 14px; line-height: 20px; color: var(--primary-text-color);
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .status { font-size: 12px; line-height: 16px; color: var(--secondary-text-color);
                  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .fading .status { color: var(--lft-color); }
        .slider {
          position: relative; flex: 1; min-height: 36px; border-radius: 12px;
          overflow: hidden; cursor: pointer; touch-action: none; outline: none;
          background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.08);
        }
        .slider:focus-visible { box-shadow: 0 0 0 2px var(--primary-color); }
        .fill { position: absolute; inset: 0 auto 0 0; width: 0; }
        .b .fill { background: var(--lft-color); opacity: 0.85; }
        .f .fill { background: var(--primary-color); opacity: 0.55; }
        .handle {
          position: absolute; top: 25%; bottom: 25%; width: 4px; margin-left: -10px;
          border-radius: 2px; background: #fff; opacity: 0.9; pointer-events: none;
        }
        .lbl {
          position: absolute; inset: 0; display: flex; align-items: center; justify-content: space-between;
          padding: 0 12px; font-size: 12px; font-weight: 500; pointer-events: none;
          color: var(--primary-text-color); text-shadow: 0 0 3px rgba(0,0,0,0.5);
        }
        .lbl ha-icon { --mdc-icon-size: 16px; opacity: 0.8; }
        .lbl span { display: flex; align-items: center; gap: 6px; }
        .unavail { opacity: 0.5; pointer-events: none; }
      </style>
      <ha-card>
        <div class="head">
          <div class="icon" title="Toggle using fade time"><ha-icon></ha-icon></div>
          <div class="text"><div class="name"></div><div class="status"></div></div>
        </div>
        <div class="slider b" tabindex="0" role="slider" aria-label="Brightness">
          <div class="fill"></div><div class="handle"></div>
          <div class="lbl"><span><ha-icon icon="mdi:brightness-6"></ha-icon><b class="bt"></b></span></div>
        </div>
        <div class="slider f" tabindex="0" role="slider" aria-label="Fade time">
          <div class="fill"></div><div class="handle"></div>
          <div class="lbl"><span><ha-icon icon="mdi:timer-sand"></ha-icon><b class="ft"></b></span></div>
        </div>
      </ha-card>`;

    const $ = (s) => this.shadowRoot.querySelector(s);
    this._el = {
      card: $("ha-card"), icon: $(".icon ha-icon"), name: $(".name"), status: $(".status"),
      b: $(".slider.b"), f: $(".slider.f"), bt: $(".bt"), ft: $(".ft"),
    };

    $(".icon").addEventListener("click", () => this._toggle());
    $(".text").addEventListener("click", () => this._moreInfo());

    this._bindSlider(this._el.b, {
      onMove: (frac) => { this._dragB = Math.round(frac * 100); this._update(); },
      onCommit: () => { const v = this._dragB; this._dragB = null; this._setBrightness(v); },
      onKey: (dir) => {
        const cur = this._dragB != null ? this._dragB : this._brightnessPct();
        this._dragB = Math.min(100, Math.max(0, cur + dir * 5)); this._update();
        clearTimeout(this._keyT); this._keyT = setTimeout(() => { const v = this._dragB; this._dragB = null; this._setBrightness(v); }, 700);
      },
    });
    this._bindSlider(this._el.f, {
      onMove: (frac) => { this._fadeIdx = Math.round(frac * (FADE_STEPS.length - 1)); this._update(); },
      onCommit: () => store(`lutron-fader-tile:${this._config.entity}:fade`, this._fadeIdx),
      onKey: (dir) => {
        this._fadeIdx = Math.min(FADE_STEPS.length - 1, Math.max(0, this._fadeIdx + dir));
        store(`lutron-fader-tile:${this._config.entity}:fade`, this._fadeIdx); this._update();
      },
    });
    this._built = true;
  }

  _bindSlider(el, { onMove, onCommit, onKey }) {
    const frac = (ev) => {
      const r = el.getBoundingClientRect();
      return Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    };
    let active = false;
    el.addEventListener("pointerdown", (ev) => {
      active = true; el.setPointerCapture(ev.pointerId); onMove(frac(ev));
    });
    el.addEventListener("pointermove", (ev) => { if (active) onMove(frac(ev)); });
    const end = (ev) => {
      if (!active) return;
      active = false;
      try { el.releasePointerCapture(ev.pointerId); } catch (e) { /* already released */ }
      onCommit();
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("keydown", (ev) => {
      if (["ArrowRight", "ArrowUp"].includes(ev.key)) { onKey(1); ev.preventDefault(); }
      if (["ArrowLeft", "ArrowDown"].includes(ev.key)) { onKey(-1); ev.preventDefault(); }
    });
  }

  _brightnessPct() {
    const s = this._stateObj;
    if (!s || s.state !== "on") return 0;
    const b = s.attributes.brightness;
    return b == null ? 100 : Math.round((b / 255) * 100);
  }

  _setBrightness(pct) {
    if (pct == null) return;
    const transition = this._fadeSeconds;
    const entity_id = this._config.entity;
    if (transition > 0) {
      this._fadeTarget = pct;
      this._fadeEnd = Date.now() + transition * 1000;
      store(`lutron-fader-tile:${entity_id}:fade_end`, `${this._fadeEnd}|${pct}`);
    }
    if (pct <= 0) {
      this._hass.callService("light", "turn_off", { entity_id, transition });
    } else {
      this._hass.callService("light", "turn_on", { entity_id, brightness_pct: pct, transition });
    }
  }

  _toggle() {
    const on = this._stateObj && this._stateObj.state === "on";
    this._setBrightness(on ? 0 : 100);
  }

  _moreInfo() {
    const ev = new Event("hass-more-info", { bubbles: true, composed: true });
    ev.detail = { entityId: this._config.entity };
    this.dispatchEvent(ev);
  }

  _isFading() {
    const fs = this._fadeSensor;
    if (fs) return fs.state === "fading";
    return this._fadeEnd && Date.now() < this._fadeEnd;
  }

  _updateStatus() {
    if (!this._built || !this._hass) return;
    const s = this._stateObj;
    if (!s || s.state === "unavailable") {
      this._el.status.textContent = "Unavailable";
      return;
    }
    const fading = this._isFading();
    this._el.card.classList.toggle("fading", !!fading);
    if (fading) {
      if (!this._fadeEnd) {
        const saved = (store(`lutron-fader-tile:${this._config.entity}:fade_end`) || "").split("|");
        this._fadeEnd = parseInt(saved[0], 10) || null;
        this._fadeTarget = saved[1] != null ? parseInt(saved[1], 10) : null;
      }
      const left = this._fadeEnd ? (this._fadeEnd - Date.now()) / 1000 : null;
      const tgt = this._fadeTarget != null ? (this._fadeTarget === 0 ? "off" : `${this._fadeTarget}%`) : "target";
      this._el.status.textContent = left != null && left > 0
        ? `Fading to ${tgt} · ${fmtClock(left)} left`
        : `Fading to ${tgt}`;
    } else {
      this._el.status.textContent = s.state === "on" ? `${this._brightnessPct()}%` : "Off";
    }
  }

  _update() {
    if (!this._built || !this._hass) return;
    const s = this._stateObj;
    const unavailable = !s || s.state === "unavailable";
    const on = !unavailable && s.state === "on";

    this._el.card.classList.toggle("on", on);
    this._el.card.classList.toggle("unavail", unavailable);
    this._el.name.textContent = this._config.name || (s && s.attributes.friendly_name) || this._config.entity;
    this._el.icon.setAttribute("icon", this._config.icon || (s && s.attributes.icon) || (on ? "mdi:lightbulb" : "mdi:lightbulb-off"));

    if (on && s.attributes.rgb_color) {
      this._el.card.style.setProperty("--lft-color", `rgb(${s.attributes.rgb_color.join(",")})`);
    } else {
      this._el.card.style.removeProperty("--lft-color");
    }

    const b = this._dragB != null ? this._dragB : this._brightnessPct();
    this._setFill(this._el.b, b / 100);
    this._el.bt.textContent = this._dragB != null ? `Set ${b}%` : (b ? `${b}%` : "Off");
    this._el.b.setAttribute("aria-valuenow", b);

    const fi = this._fadeIdx / (FADE_STEPS.length - 1);
    this._setFill(this._el.f, fi);
    this._el.ft.textContent = `Fade ${fmtDuration(this._fadeSeconds)}`;
    this._el.f.setAttribute("aria-valuetext", fmtDuration(this._fadeSeconds));

    this._updateStatus();
  }

  _setFill(el, frac) {
    const pct = `${Math.round(frac * 1000) / 10}%`;
    el.querySelector(".fill").style.width = pct;
    el.querySelector(".handle").style.left = `max(14px, ${pct})`;
  }
}

customElements.define("lutron-fader-tile", LutronFaderTile);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "lutron-fader-tile",
  name: "Lutron Fader Tile",
  description: "Tile-sized light control with a brightness slider and a fade-time slider (up to 60 min).",
  preview: true,
});

console.info(`%c LUTRON-FADER-TILE %c v${VERSION} `, "background:#f4c344;color:#000", "background:#333;color:#fff");
