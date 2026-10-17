const MAX_FADE_SECONDS = 14400;     // 4 hours
const SENSOR_RETRY_MS = 30000;      // how often to look again for a missing fade sensor

// Card states, worked out from Home Assistant's state on every update:
//
//   WAITING ──light appears──▶ READY ◀──────── fade sensor → idle ─────────┐
//                               │  ▲                                       │
//                   Start / Off │  └─ call done / failed                   │
//                               ▼            │                             │
//                            SENDING ────────┘     fade sensor → fading    │
//                                                        ▼                 │
//                                                      FADING ─────────────┘
//   any ──light unavailable──▶ UNAVAILABLE
//
// The only state the card keeps itself is _sending (a service call is in
// flight) and _dragging (the slider is being dragged).
const State = Object.freeze({
  WAITING: 'waiting',
  UNAVAILABLE: 'unavailable',
  SENDING: 'sending',
  FADING: 'fading',
  READY: 'ready',
});

function formatDuration(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

class LutronFaderCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._built = false;
    this._sending = false;
    this._dragging = false;
    this._lastLightPct = null;    // light brightness the slider was last synced to
    this._fadeSensorId = null;    // cached lookup of this light's fade sensor
    this._sensorSearchedAt = 0;
    this._tickTimer = null;
    // Stashed refs set in _buildCard; used by _updateState and _setControlsDisabled
    this._slider = null;
    this._startButton = null;
    this._offButton = null;
    this._fadeHours = null;
    this._fadeMinutes = null;
    this._fadeSeconds = null;
  }

  setConfig(config) {
    if (!config.entity) {
      throw new Error('You need to define an entity');
    }
    this.config = config;
    this._fadeSensorId = null;
    this._sensorSearchedAt = 0;
  }

  set hass(hass) {
    this._hass = hass;

    if (!this._built) {
      if (hass.states[this.config.entity]) {
        this._buildCard();
        this._built = true;
      } else {
        this._renderWaiting();
        return;
      }
    }

    this._updateState();
  }

  connectedCallback() {
    if (this._built) this._updateState();
  }

  disconnectedCallback() {
    this._stopTick();
  }

  // ------------------------------------------------------------------
  // State
  // ------------------------------------------------------------------

  _cardState() {
    const light = this._hass.states[this.config.entity];
    if (!light) return this._built ? State.UNAVAILABLE : State.WAITING;
    if (light.state === 'unavailable' || light.state === 'unknown') return State.UNAVAILABLE;
    if (this._sending) return State.SENDING;
    const fade = this._fadeSensor();
    if (fade && fade.state === 'fading') return State.FADING;
    return State.READY;
  }

  _fadeSensor() {
    const states = this._hass.states;
    if (this.config.fade_entity) return states[this.config.fade_entity];

    if (this._fadeSensorId && states[this._fadeSensorId]) return states[this._fadeSensorId];

    // Look for the sensor that names this light; don't rescan every update if there is none
    const now = Date.now();
    if (now - this._sensorSearchedAt < SENSOR_RETRY_MS) return undefined;
    this._sensorSearchedAt = now;

    const entityId = this.config.entity;
    const match = Object.values(states).find(
      (s) => s.entity_id.startsWith('sensor.') && s.attributes.light_entity_id === entityId
    );
    const fallback = `sensor.${entityId.split('.')[1]}_fade`;
    this._fadeSensorId = match ? match.entity_id : (states[fallback] ? fallback : null);
    return this._fadeSensorId ? states[this._fadeSensorId] : undefined;
  }

  // Progress of a fade, calculated here so the countdown ticks every second
  _fadeProgress(fade) {
    const a = fade.attributes;
    const start = Date.parse(a.started_at);
    const end = Date.parse(a.ends_at);
    const now = Date.now();
    const span = end - start;
    const progress = span > 0 ? Math.min(Math.max((now - start) / span, 0), 1) : 1;
    return {
      startPct: a.start_pct,
      targetPct: a.target_pct,
      livePct: Math.round(a.start_pct + (a.target_pct - a.start_pct) * progress),
      progress,
      remainingMs: end - now,
    };
  }

  _startTick() {
    if (this._tickTimer) return;
    this._tickTimer = setInterval(() => this._updateState(), 1000);
  }

  _stopTick() {
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  _renderWaiting() {
    this.shadowRoot.innerHTML = `
      <ha-card style="
        background: var(--ha-card-background, var(--card-background-color, white));
        border-radius: var(--ha-card-border-radius, 12px);
        box-shadow: var(--ha-card-box-shadow, 0 2px 8px rgba(0,0,0,0.1));
        padding: 16px;
        display: flex;
        align-items: center;
        justify-content: center;
        min-height: 80px;
        color: var(--secondary-text-color);
        font-size: 14px;
      "></ha-card>
    `;
    this.shadowRoot.querySelector('ha-card').textContent = `Waiting for ${this.config.entity}…`;
  }

  _buildCard() {
    // Clear any content from _renderWaiting (or a previous build)
    this.shadowRoot.innerHTML = '';

    const card = document.createElement('ha-card');
    this.content = document.createElement('div');
    this.content.style.padding = '16px';
    card.appendChild(this.content);
    this.shadowRoot.appendChild(card);

    const style = document.createElement('style');
    style.textContent = `
      ha-card {
        background: var(--ha-card-background, var(--card-background-color, white));
        border-radius: var(--ha-card-border-radius, 12px);
        box-shadow: var(--ha-card-box-shadow, 0 2px 8px rgba(0,0,0,0.1));
      }
      .header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 16px;
      }
      .entity-name {
        font-size: 18px;
        font-weight: 500;
        color: var(--primary-text-color);
      }
      .state-badge {
        padding: 4px 12px;
        border-radius: 12px;
        font-size: 14px;
        font-weight: 500;
        color: white;
      }
      .state-badge.on {
        background: var(--primary-color);
      }
      .state-badge.off {
        background: var(--disabled-text-color);
      }
      .state-badge.fading {
        background: var(--accent-color, var(--primary-color));
      }
      .state-badge.sending {
        background: var(--secondary-text-color);
      }
      .state-badge.unavailable {
        background: var(--warning-color, #ff9800);
      }
      .current-state {
        font-size: 14px;
        color: var(--secondary-text-color);
        margin-bottom: 16px;
      }
      .fade-panel {
        margin-bottom: 16px;
      }
      /* A brightness gauge: 0% at the left, 100% at the right. The fill is the
         current level, so it grows rightward when brightening and shrinks
         leftward when dimming, towards the target marker. */
      .fade-bar {
        position: relative;
        height: 8px;
        border-radius: 4px;
        background: var(--divider-color);
      }
      .fade-bar-fill {
        height: 100%;
        width: 0%;
        border-radius: 4px;
        background: var(--accent-color, var(--primary-color));
        transition: width 1s linear;
      }
      .fade-bar-target {
        position: absolute;
        top: -3px;
        width: 2px;
        height: 14px;
        margin-left: -1px;
        background: var(--primary-text-color);
      }
      .fade-scale {
        display: flex;
        justify-content: space-between;
        font-size: 12px;
        color: var(--secondary-text-color);
        margin-top: 4px;
      }
      .fade-remaining {
        font-size: 14px;
        color: var(--secondary-text-color);
        margin-top: 2px;
      }
      .tracker-note {
        font-size: 12px;
        color: var(--secondary-text-color);
        margin-bottom: 12px;
      }
      .slider-container {
        margin-bottom: 16px;
      }
      .slider-label {
        font-size: 14px;
        color: var(--secondary-text-color);
        margin-bottom: 8px;
      }
      input[type="range"] {
        width: 100%;
        height: 40px;
        -webkit-appearance: none;
        appearance: none;
        background: transparent;
      }
      input[type="range"]::-webkit-slider-runnable-track {
        width: 100%;
        height: 8px;
        background: var(--primary-color);
        border-radius: 4px;
        opacity: 0.3;
      }
      input[type="range"]::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: var(--primary-color);
        cursor: pointer;
        margin-top: -8px;
      }
      input[type="range"]::-moz-range-track {
        width: 100%;
        height: 8px;
        background: var(--primary-color);
        border-radius: 4px;
        opacity: 0.3;
      }
      input[type="range"]::-moz-range-thumb {
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: var(--primary-color);
        cursor: pointer;
        border: none;
      }
      .fade-time-container {
        margin-bottom: 16px;
      }
      .fade-time-label {
        font-size: 14px;
        color: var(--secondary-text-color);
        margin-bottom: 8px;
      }
      input[type="number"] {
        width: 100%;
        padding: 12px;
        font-size: 16px;
        border: 1px solid var(--divider-color);
        border-radius: 8px;
        background: var(--primary-background-color);
        color: var(--primary-text-color);
        box-sizing: border-box;
      }
      .button-container {
        display: flex;
        gap: 8px;
      }
      button {
        flex: 1;
        padding: 12px;
        font-size: 16px;
        font-weight: 500;
        border: none;
        border-radius: 8px;
        cursor: pointer;
        transition: background 0.2s;
      }
      .start-button {
        background: var(--primary-color);
        color: white;
      }
      .start-button:hover {
        opacity: 0.9;
      }
      .start-button:active {
        opacity: 0.8;
      }
      .off-button {
        background: var(--disabled-text-color);
        color: white;
      }
      .off-button:hover {
        opacity: 0.9;
      }
      .off-button:active {
        opacity: 0.8;
      }
      button:disabled,
      input:disabled {
        opacity: 0.4;
        cursor: not-allowed;
        pointer-events: none;
      }
      .brightness-display {
        display: flex;
        justify-content: center;
        align-items: center;
        gap: 4px;
        font-size: 16px;
        color: var(--primary-text-color);
        margin-top: 4px;
      }
      .brightness-display input[type="number"] {
        width: 72px;
        padding: 6px 4px;
        text-align: center;
      }
      .error {
        color: var(--error-color);
        font-size: 12px;
        margin-top: 4px;
      }
      .time-input-row {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .time-input-row input[type="number"] {
        flex: 1;
        text-align: center;
        padding: 12px 4px;
      }
      .time-input-row .time-sep {
        font-size: 20px;
        font-weight: 500;
        color: var(--primary-text-color);
      }
      .time-input-row .time-unit {
        font-size: 11px;
        color: var(--secondary-text-color);
        text-align: center;
        margin-top: 2px;
      }
      .time-field {
        display: flex;
        flex-direction: column;
        flex: 1;
      }
    `;
    this.shadowRoot.appendChild(style);

    const entityId = this.config.entity;
    const light = this._hass.states[entityId];
    const name = this.config.name || light.attributes.friendly_name || entityId;

    this.content.innerHTML = `
      <div class="header">
        <div class="entity-name" id="entity-name"></div>
        <div class="state-badge off" id="state-badge"></div>
      </div>
      <div class="current-state" id="current-state"></div>
      <div class="fade-panel" id="fade-panel" style="display: none;">
        <div class="fade-bar">
          <div class="fade-bar-fill" id="fade-bar-fill"></div>
          <div class="fade-bar-target" id="fade-bar-target"></div>
        </div>
        <div class="fade-scale"><span>0%</span><span>100%</span></div>
        <div class="fade-remaining" id="fade-remaining"></div>
      </div>
      <div class="tracker-note" id="tracker-note" style="display: none;">
        Install the Lutron Fader integration to see fade progress.
      </div>
      <div class="slider-container">
        <div class="slider-label">Desired Brightness</div>
        <input type="range" min="0" max="100" value="0" id="brightness-slider">
        <div class="brightness-display">
          <input type="number" min="0" max="100" step="1" value="0" id="brightness-value"
                 aria-label="Desired brightness (%)">%
        </div>
      </div>
      <div class="fade-time-container">
        <div class="fade-time-label">Fade Time (max 4 hours)</div>
        <div class="time-input-row">
          <div class="time-field">
            <input type="number" min="0" max="4" value="0" id="fade-hours" placeholder="0">
            <div class="time-unit">HH</div>
          </div>
          <span class="time-sep">:</span>
          <div class="time-field">
            <input type="number" min="0" max="59" value="0" id="fade-minutes" placeholder="0">
            <div class="time-unit">MM</div>
          </div>
          <span class="time-sep">:</span>
          <div class="time-field">
            <input type="number" min="0" max="59" value="0" id="fade-seconds" placeholder="0">
            <div class="time-unit">SS</div>
          </div>
        </div>
        <div id="fade-time-error" class="error" style="display: none;"></div>
      </div>
      <div class="button-container">
        <button class="off-button" id="off-button">Turn Off</button>
        <button class="start-button" id="start-button">Start Fade</button>
      </div>
    `;

    // Set the name as text, not HTML — friendly names are user-controlled
    this.content.querySelector('#entity-name').textContent = name;

    // Stash refs so _updateState and _setControlsDisabled can reach them without querySelector
    this._slider = this.content.querySelector('#brightness-slider');
    this._brightnessInput = this.content.querySelector('#brightness-value');
    this._startButton = this.content.querySelector('#start-button');
    this._offButton = this.content.querySelector('#off-button');
    this._fadeHours = this.content.querySelector('#fade-hours');
    this._fadeMinutes = this.content.querySelector('#fade-minutes');
    this._fadeSeconds = this.content.querySelector('#fade-seconds');

    const fadeTimeError = this.content.querySelector('#fade-time-error');

    const getFadeSeconds = () => {
      const h = parseInt(this._fadeHours.value) || 0;
      const m = parseInt(this._fadeMinutes.value) || 0;
      const s = parseInt(this._fadeSeconds.value) || 0;
      return h * 3600 + m * 60 + s;
    };

    const validateFadeTime = () => {
      if (getFadeSeconds() > MAX_FADE_SECONDS) {
        fadeTimeError.textContent = 'Fade time must not exceed 4 hours';
        fadeTimeError.style.display = 'block';
        return false;
      }
      fadeTimeError.style.display = 'none';
      return true;
    };

    // While dragging, don't let light updates move the slider under the user's finger
    this._slider.addEventListener('pointerdown', () => { this._dragging = true; });
    this._slider.addEventListener('pointerup', () => { this._dragging = false; });
    this._slider.addEventListener('pointercancel', () => { this._dragging = false; });
    this._slider.addEventListener('change', () => { this._dragging = false; });
    this._slider.addEventListener('input', (e) => {
      this._brightnessInput.value = e.target.value;
    });

    // Type an exact brightness; the slider follows. While the box has focus,
    // light updates don't overwrite what's being typed.
    this._brightnessInput.addEventListener('focus', () => { this._dragging = true; });
    this._brightnessInput.addEventListener('input', (e) => {
      const pct = parseInt(e.target.value);
      if (!Number.isNaN(pct)) this._slider.value = Math.min(100, Math.max(0, pct));
    });
    this._brightnessInput.addEventListener('blur', () => {
      this._dragging = false;
      // Settle on a valid value when leaving the box
      this._brightnessInput.value = this._slider.value;
    });

    [this._fadeHours, this._fadeMinutes, this._fadeSeconds].forEach(input => {
      input.addEventListener('input', validateFadeTime);
    });

    // SENDING until Home Assistant answers; surface failures instead of failing silently
    const callService = async (service, data) => {
      fadeTimeError.style.display = 'none';
      this._sending = true;
      this._updateState();
      try {
        await this._hass.callService('light', service, data);
      } catch (err) {
        fadeTimeError.textContent = `Command failed: ${err?.message || err}`;
        fadeTimeError.style.display = 'block';
      } finally {
        this._sending = false;
        this._updateState();
      }
    };

    this._startButton.addEventListener('click', () => {
      if (!validateFadeTime()) return;
      callService('turn_on', {
        entity_id: entityId,
        brightness_pct: parseInt(this._slider.value),
        transition: getFadeSeconds()
      });
    });

    this._offButton.addEventListener('click', () => {
      if (!validateFadeTime()) return;
      callService('turn_off', {
        entity_id: entityId,
        transition: getFadeSeconds()
      });
    });
  }

  _setControlsDisabled(disabled) {
    [this._slider, this._brightnessInput, this._startButton, this._offButton,
     this._fadeHours, this._fadeMinutes, this._fadeSeconds].forEach(el => {
      if (el) el.disabled = disabled;
    });
  }

  _setBadge(text, cls) {
    const badge = this.content.querySelector('#state-badge');
    badge.textContent = text;
    badge.className = `state-badge ${cls}`;
  }

  _updateState() {
    if (!this.content || !this._hass) return;

    const state = this._cardState();
    const light = this._hass.states[this.config.entity];
    const fade = this._fadeSensor();
    const currentState = this.content.querySelector('#current-state');
    const fadePanel = this.content.querySelector('#fade-panel');

    if (state === State.FADING) this._startTick(); else this._stopTick();

    this.content.querySelector('#tracker-note').style.display =
      fade || state === State.UNAVAILABLE ? 'none' : 'block';

    if (state === State.UNAVAILABLE) {
      this._setBadge('UNAVAILABLE', 'unavailable');
      currentState.textContent = 'Current: Unavailable';
      fadePanel.style.display = 'none';
      this._setControlsDisabled(true);
      return;
    }

    const isOn = light.state === 'on';
    const lightPct = isOn ? Math.round(((light.attributes.brightness ?? 0) / 255) * 100) : 0;

    // Follow the light only when its brightness really changes, so a value the
    // user picked stays put; never while they're dragging
    if (lightPct !== this._lastLightPct && !this._dragging) {
      this._slider.value = lightPct;
      this._brightnessInput.value = lightPct;
      this._lastLightPct = lightPct;
    }

    this._setControlsDisabled(state === State.SENDING);

    if (state === State.FADING) {
      const p = this._fadeProgress(fade);
      this._setBadge('FADING', 'fading');
      currentState.textContent = `Current: ${p.livePct}%`;
      fadePanel.style.display = 'block';
      this.content.querySelector('#fade-bar-fill').style.width = `${p.livePct}%`;
      this.content.querySelector('#fade-bar-target').style.left = `${p.targetPct}%`;
      this.content.querySelector('#fade-remaining').textContent = p.remainingMs > 0
        ? `Fading ${p.startPct}% → ${p.targetPct}% · ${formatDuration(p.remainingMs)} left`
        : `Finishing fade to ${p.targetPct}%…`;
      return;
    }

    fadePanel.style.display = 'none';
    if (state === State.SENDING) {
      this._setBadge('SENDING', 'sending');
    } else {
      this._setBadge(isOn ? 'ON' : 'OFF', isOn ? 'on' : 'off');
    }
    currentState.textContent = `Current: ${isOn ? lightPct + '%' : 'Off'}`;
  }

  getCardSize() {
    return 5;
  }
}

customElements.define('lutron-fader-card', LutronFaderCard);

// Add the card to the custom card registry
window.customCards = window.customCards || [];
window.customCards.push({
  type: 'lutron-fader-card',
  name: 'Lutron Fader Card',
  description: 'Start long native fades on Lutron lights and watch their progress',
  preview: false,
});

console.info(
  '%c LUTRON-FADER-CARD %c Version 2.0.0 ',
  'color: white; background: #039be5; font-weight: 700;',
  'color: #039be5; background: white; font-weight: 700;'
);
