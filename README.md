# SmartBulb

Control a TP-Link Tapo L530 colour bulb from the GNOME top bar: on/off, brightness,
colour temperature, a colour wheel, and an f.lux-style schedule that dims the bulb
after sunset. Everything runs on the local network; nothing goes through the Tapo
cloud after setup.

![Top-bar menu](docs/menu.png)

Two pieces:

- `bulb.py` – small CLI on top of [python-kasa](https://github.com/python-kasa/python-kasa).
  Every command prints the bulb state as JSON.
- `extension/` – GNOME Shell 46 extension that adds a top-bar button. Its menu has a
  power switch, a "Follow daylight" switch, brightness and temperature sliders and a
  colour wheel; it calls `bulb.py`.

Tested with an L530E(EU), hardware 3.0, firmware 1.4.4, on Ubuntu 24.04 (GNOME 46, Wayland).

## Requirements

- [uv](https://docs.astral.sh/uv/)
- GNOME Shell 46
- The bulb already set up in the Tapo app, and your Tapo account email and password

## 1. Turn on Third-Party Compatibility

Recent Tapo firmware logs in with TPAP, which python-kasa (0.13.0) does not support
yet. In the Tapo app open **Me → Tapo Lab → Third-Party Compatibility** and switch it
on. The bulb then accepts KLAP, which python-kasa does support.

Check it worked (replace the IP with your bulb's):

```sh
uvx --from python-kasa kasa --target 192.168.1.x discover raw | grep encrypt_type
# "encrypt_type":"KLAP"   <- good
# "encrypt_type":"TPAP"   <- switch is still off, or the bulb hasn't picked it up yet (power-cycle it)
```

To find the bulb's IP, look in your router's DHCP list or run
`uvx --from python-kasa kasa discover`.

## 2. Install the CLI

```sh
git clone https://github.com/FilippoL/SmartBulb.git
cd SmartBulb
cp .env.example .env
chmod 600 .env          # it holds your Tapo password in plain text
$EDITOR .env            # fill KASA_USERNAME, KASA_PASSWORD, BULB_HOST, LATITUDE, LONGITUDE
uv sync
```

Try it:

```sh
.venv/bin/python bulb.py state
# {"on": true, "brightness": 100, "temp": 2500, "hue": 0, "mode": "white"}
```

| Command | Effect |
|---|---|
| `state` | print state only |
| `on` / `off` / `toggle` | power |
| `brightness <1-100>` | brightness in % |
| `temp <2500-6500>` | white light, colour temperature in K |
| `color <hue 0-360> <sat 0-100>` | coloured light, keeps brightness |
| `daylight` | set brightness from the sun's position (see below); does nothing if the bulb is off |

`mode` is `white` or `color`. The bulb reports `temp: 0` while it is in colour mode.

Each call takes about 0.6 s: it connects with a fixed KLAP config instead of the
~10 s discovery that `kasa --host` does.

## 3. Install the extension

The extension finds `bulb.py` and `.venv` by following its own symlink, so link it
rather than copying it:

```sh
ln -s "$PWD/extension" ~/.local/share/gnome-shell/extensions/smartbulb@local
```

On Wayland GNOME Shell only loads new extensions at login, so log out and back in, then:

```sh
gnome-extensions enable smartbulb@local
```

A brightness icon appears in the top bar. Click it for the menu. The icon is dimmed
while the bulb is off.

Slider moves are sent 300 ms after you stop moving, and commands run one at a time,
so dragging never queues up a burst of requests. The state is re-read every time the
menu opens, so changes made from the Tapo app show up too.

## Colour wheel

Hue goes around the wheel, saturation from white in the centre to full colour at the
rim. Click or drag; the colour is sent when you release (or drag off the wheel). The
marker shows the bulb's current colour and is hidden while it is in white mode.
Moving the Temperature slider puts the bulb back in white mode.

## Follow daylight

Like f.lux, but for the bulb's brightness only: colour and temperature are never
touched. With the switch on, every 5 minutes `bulb.py daylight` works out the sun's
elevation at `LATITUDE`/`LONGITUDE` (NOAA approximation, no network calls) and sets:

- 100 % while the sun is more than 6° above the horizon
- 30 % once it is more than 6° below (end of civil twilight)
- a linear ramp in between, roughly 40–60 minutes around sunrise and sunset

It also runs when you switch the bulb on. Moving the Brightness slider by hand turns
the schedule off, so a manual choice isn't undone five minutes later. The switch state
is kept in `~/.config/smartbulb.json`. The levels and the ramp are constants at the top
of `bulb.py` (`DAY_BRIGHTNESS`, `NIGHT_BRIGHTNESS`, `RAMP_LOW`, `RAMP_HIGH`).

GNOME's own sunrise/sunset data (used by Night Light) is only available with location
services on, so the coordinates come from `.env` instead. City-level precision is plenty.

Check the maths with `.venv/bin/python test_daylight.py`.

## Troubleshooting

- **"Bulb unreachable" in the menu** – run `.venv/bin/python bulb.py state` in a
  terminal to see the real error. Most often the bulb went back to TPAP after a
  firmware update (redo step 1), or its IP changed (update `BULB_HOST`).
- **Extension logs** – `journalctl --user -f -o cat /usr/bin/gnome-shell | grep smartbulb`
- **Testing without logging out** –
  `dbus-run-session -- gnome-shell --nested --wayland` opens a nested shell window
  that loads the extension.
- **Other GNOME versions** – `metadata.json` only lists `"46"`. The code uses the
  ESM extension API (GNOME 45+), so adding your version there may be all it needs,
  but it is untested.

## Layout

```
bulb.py              CLI
test_daylight.py     sun-position checks
pyproject.toml       dependencies (python-kasa)
uv.lock
.env.example         copy to .env
extension/
  metadata.json
  extension.js       top-bar button, menu and colour wheel
docs/                screenshots
```

## License

MIT, see `LICENSE`.
