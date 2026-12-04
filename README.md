# SmartBulb

Control a TP-Link Tapo L530 colour bulb from the GNOME top bar: on/off, brightness,
colour temperature and colour. Everything runs on the local network; nothing goes
through the Tapo cloud after setup.

Two pieces:

- `bulb.py` – small CLI on top of [python-kasa](https://github.com/python-kasa/python-kasa).
  Every command prints the bulb state as JSON.
- `extension/` – GNOME Shell 46 extension that adds a top-bar button. Its menu has a
  power switch and sliders for brightness, temperature and colour; it calls `bulb.py`.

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
$EDITOR .env            # fill KASA_USERNAME, KASA_PASSWORD, BULB_HOST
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
| `hue <0-360>` | coloured light at full saturation, keeps brightness |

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
pyproject.toml       dependencies (python-kasa)
uv.lock
.env.example         copy to .env
extension/
  metadata.json
  extension.js       top-bar button and menu
```
