"""Control the Tapo L530 bulb. Prints the bulb state as JSON after every command.

Usage: bulb.py state | on | off | toggle | brightness <1-100> | temp <2500-6500> | hue <0-360>
"""

import asyncio
import json
import os
import sys
from pathlib import Path

from kasa import Credentials, Device, DeviceConfig, Module
from kasa.deviceconfig import DeviceConnectionParameters


def load_env() -> None:
    env = Path(__file__).with_name(".env")
    for line in env.read_text().splitlines():
        key, sep, value = line.partition("=")
        if sep and not key.lstrip().startswith("#"):
            os.environ.setdefault(key.strip(), value.strip().strip("'\""))


async def connect() -> Device:
    # Fixed KLAP config skips the ~10 s discovery `kasa --host` does.
    # Needs "Third-Party Compatibility" on in the Tapo app, otherwise the bulb speaks TPAP.
    config = DeviceConfig(
        host=os.environ["BULB_HOST"],
        credentials=Credentials(os.environ["KASA_USERNAME"], os.environ["KASA_PASSWORD"]),
        connection_type=DeviceConnectionParameters.from_values(
            "SMART.TAPOBULB", "KLAP", login_version=2
        ),
    )
    return await Device.connect(config=config)


def state(dev: Device) -> dict:
    light = dev.modules[Module.Light]
    hue, sat, _ = light.hsv
    return {
        "on": dev.is_on,
        "brightness": light.brightness,
        "temp": light.color_temp,
        "hue": hue,
        # the bulb reports color_temp 0 while in colour mode
        "mode": "color" if light.color_temp == 0 and sat > 0 else "white",
    }


async def main(argv: list[str]) -> dict:
    cmd, arg = argv[0], (int(argv[1]) if len(argv) > 1 else None)
    dev = await connect()
    try:
        light = dev.modules[Module.Light]
        if cmd == "on":
            await dev.turn_on()
        elif cmd == "off":
            await dev.turn_off()
        elif cmd == "toggle":
            await (dev.turn_off() if dev.is_on else dev.turn_on())
        elif cmd == "brightness":
            await light.set_brightness(max(1, min(100, arg)))
        elif cmd == "temp":
            await light.set_color_temp(max(2500, min(6500, arg)))
        elif cmd == "hue":
            await light.set_hsv(arg % 360, 100, light.brightness or 100)
        elif cmd != "state":
            raise SystemExit(__doc__)
        if cmd != "state":
            await dev.update()
        return state(dev)
    finally:
        await dev.disconnect()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    load_env()
    print(json.dumps(asyncio.run(main(sys.argv[1:]))))
