# Lutron Fader Card

A Lovelace card for starting long **native fades** on Lutron lights and watching them happen. It's the companion to the [Lutron Fader](https://github.com/rblancarte/lutron-fader) integration.

The card sends fades straight to your **official** Lutron light (`light.turn_on` / `light.turn_off` with a `transition`), which the Lutron hub runs in hardware. With Lutron Fader 2.0 installed, the card also reads that light's `sensor.<light>_fade` and shows the fade's progress. The hub itself only ever reports the target.

## Installation

### Step 1: Download the Card

Download `lutron-fader-card.js` from the [latest release](https://github.com/rblancarte/lutron-fader-card/releases) and copy it to your Home Assistant `config/www/` directory.

### Step 2: Add the Resource

Go to **Settings → Dashboards → Resources** (☰ menu in top right → Resources)

Click **"+ Add Resource"** and enter:
- **URL**: `/local/lutron-fader-card.js?v=2`
- **Resource type**: **JavaScript Module**

> **Updating?** Copy the new file over, then change the number at the end of the resource URL (`?v=2` → `?v=3`) and refresh your browser. Otherwise browsers keep the cached old version.

### Step 3: Use the Card

Add to your dashboard using YAML, pointing at the **official** Lutron light:

```yaml
type: custom:lutron-fader-card
entity: light.living_room_floor_lamp
```

Or use the visual editor and search for "Lutron Fader Card"

## Features

- Slider to pick the target brightness (0–100%), or type an exact value in the box beneath it; both follow the light until you change them
- Fade time in hours, minutes and seconds (up to 4 hours)
- **Start Fade** and **Turn Off** (with the same fade time)
- While a command is on its way, the card shows **SENDING** and disables its buttons, so a double-click can't send twice
- **Live fade progress** (needs Lutron Fader 2.0): a brightness gauge that grows rightward as the light brightens and shrinks leftward as it dims, with a marker at the target, plus the live brightness and a countdown ("Fading 100% → 0% · 18:34 left")
- Shows **UNAVAILABLE** and greys out its controls when the light is unavailable
- Shows command errors from Home Assistant on the card

Fades started outside Home Assistant (the Lutron app, a Pico) show only their new level, because the hub never reports their progress.

## Configuration Options

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `entity` | string | Yes | Your **official** Lutron light (e.g. from the Lutron Caseta integration) |
| `name` | string | No | Custom name (defaults to the light's friendly name) |
| `fade_entity` | string | No | The fade sensor to read. By default the card finds the `sensor.*_fade` whose `light_entity_id` matches `entity` |

## Example

```yaml
type: custom:lutron-fader-card
entity: light.master_bedroom_ron_lamp
name: Ron's Lamp
```
