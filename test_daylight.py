"""Run with: .venv/bin/python test_daylight.py"""

from datetime import datetime, timezone

from bulb import DAY_BRIGHTNESS, NIGHT_BRIGHTNESS, daylight_brightness, sun_elevation

ROME = (41.9028, 12.4964)


def at(*a):
    return datetime(*a, tzinfo=timezone.utc)


# Solar noon in Rome is ~11:10 UTC; expected noon elevation = 90 - lat +/- 23.44
assert abs(sun_elevation(*ROME, at(2026, 6, 21, 11, 10)) - 71.5) < 1
assert abs(sun_elevation(*ROME, at(2026, 12, 21, 11, 10)) - 24.7) < 1
assert sun_elevation(*ROME, at(2026, 12, 21, 23, 10)) < -60
# Sunset in Rome on 4 Dec is ~15:39 UTC
assert abs(sun_elevation(*ROME, at(2026, 12, 4, 15, 39))) < 1.5

assert daylight_brightness(30) == DAY_BRIGHTNESS
assert daylight_brightness(-30) == NIGHT_BRIGHTNESS
assert daylight_brightness(0) == round((DAY_BRIGHTNESS + NIGHT_BRIGHTNESS) / 2)
print("ok")
