"""Control the Tapo L530 bulb. Prints the bulb state as JSON after every command.

Usage: bulb.py state | on | off | toggle | brightness <1-100> | temp <2500-6500>
             | color <hue 0-360> <saturation 0-100> | daylight
"""

import asyncio
import json
import math
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from kasa import Credentials, Device, DeviceConfig, Module
from kasa.deviceconfig import DeviceConnectionParameters

DAY_BRIGHTNESS = 100
NIGHT_BRIGHTNESS = 30
# Sun elevation band (degrees) over which brightness ramps from night to day level.
# -6 is the end of civil twilight; the ramp lasts roughly 40-60 min at mid latitudes.
RAMP_LOW, RAMP_HIGH = -6.0, 6.0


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


def sun_elevation(lat: float, lon: float, when: datetime) -> float:
    """Solar elevation in degrees (NOAA approximation, good to well under a degree)."""
    utc = when.astimezone(timezone.utc)
    hour = utc.hour + utc.minute / 60 + utc.second / 3600
    g = 2 * math.pi / 365 * (utc.timetuple().tm_yday - 1 + (hour - 12) / 24)
    eqtime = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g)
                       - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
    decl = (0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g)
            - 0.006758 * math.cos(2 * g) + 0.000907 * math.sin(2 * g)
            - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g))
    hour_angle = math.radians((hour * 60 + eqtime + 4 * lon) / 4 - 180)
    lat = math.radians(lat)
    cos_zenith = (math.sin(lat) * math.sin(decl)
                  + math.cos(lat) * math.cos(decl) * math.cos(hour_angle))
    return 90 - math.degrees(math.acos(max(-1.0, min(1.0, cos_zenith))))


def daylight_brightness(elevation: float) -> int:
    t = (elevation - RAMP_LOW) / (RAMP_HIGH - RAMP_LOW)
    return round(NIGHT_BRIGHTNESS + max(0.0, min(1.0, t)) * (DAY_BRIGHTNESS - NIGHT_BRIGHTNESS))


def state(dev: Device) -> dict:
    light = dev.modules[Module.Light]
    hue, sat, _ = light.hsv
    return {
        "on": dev.is_on,
        "brightness": light.brightness,
        "temp": light.color_temp,
        "hue": hue,
        "sat": sat,
        # the bulb reports color_temp 0 while in colour mode
        "mode": "color" if light.color_temp == 0 and sat > 0 else "white",
    }


async def main(argv: list[str]) -> dict:
    cmd, args = argv[0], [int(a) for a in argv[1:]]
    arg = args[0] if args else None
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
        elif cmd == "color":
            sat = max(0, min(100, args[1]))
            await light.set_hsv(arg % 360, sat, light.brightness or 100)
        elif cmd == "daylight":
            # Brightness only; colour and temperature are left alone. An off bulb stays off.
            elevation = sun_elevation(
                float(os.environ["LATITUDE"]), float(os.environ["LONGITUDE"]), datetime.now()
            )
            target = daylight_brightness(elevation)
            if dev.is_on and light.brightness != target:
                await light.set_brightness(target)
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
