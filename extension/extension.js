import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const TEMP_MIN = 2500;
const TEMP_MAX = 6500;
// Each CLI call costs ~0.6 s, so slider moves are sent once they settle.
const DEBOUNCE_MS = 300;
const DAYLIGHT_INTERVAL_S = 300;
const WHEEL_SIZE = 180;
// Wheel radius as a fraction of half the drawing area, leaving room for the marker.
const WHEEL_FILL = 0.92;
const CONFIG_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'smartbulb.json']);

function hsvToRgb(h, s) {
    const f = n => {
        const k = (n + h / 60) % 6;
        return 1 - s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return [f(5), f(3), f(1)];
}

function loadConfig() {
    try {
        return JSON.parse(new TextDecoder().decode(GLib.file_get_contents(CONFIG_FILE)[1]));
    } catch {
        return {};
    }
}

function saveConfig(config) {
    GLib.file_set_contents(CONFIG_FILE, JSON.stringify(config));
}

const BulbButton = GObject.registerClass(
class BulbButton extends PanelMenu.Button {
    _init(projectDir) {
        super._init(0.0, 'Smart Bulb');
        this._argv = [`${projectDir}/.venv/bin/python`, `${projectDir}/bulb.py`];
        this._queue = Promise.resolve();
        this._timeouts = new Map();
        this._syncing = false;
        this._config = loadConfig();
        this._color = null; // {hue, sat} while the bulb is in colour mode
        this._picking = false;

        this._icon = new St.Icon({icon_name: 'display-brightness-symbolic', style_class: 'system-status-icon'});
        this.add_child(this._icon);

        this._switch = new PopupMenu.PopupSwitchMenuItem('Bulb', false);
        this._switch.connect('toggled', (_item, on) => {
            this._send(on ? 'on' : 'off');
            if (on && this._config.followDaylight)
                this._send('daylight');
        });
        this.menu.addMenuItem(this._switch);

        this._follow = new PopupMenu.PopupSwitchMenuItem('Follow daylight', !!this._config.followDaylight);
        this._follow.connect('toggled', (_item, on) => this._setFollow(on));
        this.menu.addMenuItem(this._follow);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._brightness = this._addSlider('Brightness', v => {
            // Picking a brightness by hand overrides the schedule, like f.lux's "disable for now".
            if (this._config.followDaylight)
                this._setFollow(false);
            return ['brightness', Math.max(1, Math.round(v * 100))];
        });
        this._temp = this._addSlider('Temperature', v => ['temp', Math.round(TEMP_MIN + v * (TEMP_MAX - TEMP_MIN))]);
        this._wheel = this._addWheel();

        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._send('state');
        });
        this._setFollow(!!this._config.followDaylight);
        this._send('state');
    }

    _setFollow(on) {
        this._config.followDaylight = on;
        saveConfig(this._config);
        this._follow.setToggleState(on);
        if (this._daylightTimer) {
            GLib.source_remove(this._daylightTimer);
            this._daylightTimer = null;
        }
        if (!on)
            return;
        this._send('daylight');
        this._daylightTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, DAYLIGHT_INTERVAL_S, () => {
            this._send('daylight');
            return GLib.SOURCE_CONTINUE;
        });
    }

    _addSlider(label, toCommand) {
        const item = new PopupMenu.PopupBaseMenuItem({activate: false});
        item.add_child(new St.Label({text: label, style: 'min-width: 7em;', y_align: Clutter.ActorAlign.CENTER}));
        const slider = new Slider(0);
        slider.x_expand = true;
        slider.accessible_name = label;
        slider.connect('notify::value', () => {
            if (this._syncing)
                return;
            const id = this._timeouts.get(slider);
            if (id)
                GLib.source_remove(id);
            this._timeouts.set(slider, GLib.timeout_add(GLib.PRIORITY_DEFAULT, DEBOUNCE_MS, () => {
                this._timeouts.delete(slider);
                this._send(...toCommand(slider.value));
                return GLib.SOURCE_REMOVE;
            }));
        });
        item.add_child(slider);
        this.menu.addMenuItem(item);
        return slider;
    }

    // Hue goes around the wheel, saturation from white in the centre to full at the rim.
    _addWheel() {
        const item = new PopupMenu.PopupBaseMenuItem({activate: false, can_focus: false});
        const area = new St.DrawingArea({
            width: WHEEL_SIZE, height: WHEEL_SIZE, reactive: true,
            x_expand: true, x_align: Clutter.ActorAlign.CENTER,
        });
        area.accessible_name = 'Colour';
        area.connect('repaint', a => this._drawWheel(a));
        area.connect('button-press-event', (a, event) => {
            this._picking = true;
            this._pick(a, event);
            return Clutter.EVENT_STOP;
        });
        area.connect('motion-event', (a, event) => {
            if (this._picking)
                this._pick(a, event);
            return Clutter.EVENT_STOP;
        });
        const finish = (a, event) => {
            if (!this._picking)
                return Clutter.EVENT_PROPAGATE;
            this._picking = false;
            this._pick(a, event);
            this._send('color', this._color.hue, this._color.sat);
            return Clutter.EVENT_STOP;
        };
        area.connect('button-release-event', finish);
        // Dragging off the wheel commits the last colour instead of leaving a pick half done.
        area.connect('leave-event', finish);
        item.add_child(area);
        this.menu.addMenuItem(item);
        return area;
    }

    _pick(area, event) {
        const [x, y] = event.get_coords();
        const [, lx, ly] = area.transform_stage_point(x, y);
        const nx = (lx / area.width) * 2 - 1;
        const ny = (ly / area.height) * 2 - 1;
        const hue = Math.round(((Math.atan2(ny, nx) * 180) / Math.PI + 360) % 360);
        const sat = Math.round(Math.min(1, Math.hypot(nx, ny) / WHEEL_FILL) * 100);
        this._color = {hue, sat};
        area.queue_repaint();
    }

    _drawWheel(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const cx = w / 2, cy = h / 2, r = (Math.min(w, h) / 2) * WHEEL_FILL;
        for (let deg = 0; deg < 360; deg++) {
            const [red, green, blue] = hsvToRgb(deg, 1);
            const gradient = new Cairo.RadialGradient(cx, cy, 0, cx, cy, r);
            gradient.addColorStopRGB(0, 1, 1, 1);
            gradient.addColorStopRGB(1, red, green, blue);
            cr.setSource(gradient);
            cr.moveTo(cx, cy);
            // 1.5 deg wedges overlap slightly so no seams show between them.
            cr.arc(cx, cy, r, (deg * Math.PI) / 180, ((deg + 1.5) * Math.PI) / 180);
            cr.closePath();
            cr.fill();
        }
        if (this._color) {
            const a = (this._color.hue * Math.PI) / 180, d = (this._color.sat / 100) * r;
            const mx = cx + Math.cos(a) * d, my = cy + Math.sin(a) * d, mr = w / 30;
            cr.arc(mx, my, mr, 0, 2 * Math.PI);
            cr.setSourceRGB(1, 1, 1);
            cr.setLineWidth(mr / 2);
            cr.strokePreserve();
            cr.setSourceRGB(0.15, 0.15, 0.15);
            cr.setLineWidth(mr / 5);
            cr.stroke();
        }
        cr.$dispose();
    }

    // Commands run one at a time so a later one never lands before an earlier one.
    _send(...args) {
        this._queue = this._queue.then(() => this._run(args)).catch(e => this._showError(e));
    }

    async _run(args) {
        const proc = Gio.Subprocess.new([...this._argv, ...args.map(String)],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        const [stdout, stderr] = await new Promise((resolve, reject) => {
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    resolve(p.communicate_utf8_finish(res).slice(1));
                } catch (e) {
                    reject(e);
                }
            });
        });
        if (!proc.get_successful())
            throw new Error(stderr.trim().split('\n').pop() || `exit ${proc.get_exit_status()}`);
        this._sync(JSON.parse(stdout));
    }

    _sync(s) {
        this._syncing = true;
        this._switch.label.text = 'Bulb';
        this._switch.setToggleState(s.on);
        this._brightness.value = s.brightness / 100;
        if (s.mode === 'white')
            this._temp.value = (s.temp - TEMP_MIN) / (TEMP_MAX - TEMP_MIN);
        this._syncing = false;
        if (!this._picking) {
            this._color = s.mode === 'color' ? {hue: s.hue, sat: s.sat} : null;
            this._wheel.queue_repaint();
        }
        this._icon.opacity = s.on ? 255 : 110;
    }

    _showError(e) {
        console.error(`smartbulb: ${e.message}`);
        this._switch.label.text = 'Bulb unreachable';
        this._icon.opacity = 110;
    }

    destroy() {
        this._timeouts.forEach(id => GLib.source_remove(id));
        this._timeouts.clear();
        if (this._daylightTimer)
            GLib.source_remove(this._daylightTimer);
        super.destroy();
    }
});

export default class SmartBulbExtension extends Extension {
    enable() {
        // The extension dir is a symlink into the project; bulb.py and .venv live one level up.
        const info = Gio.File.new_for_path(this.path).query_info(
            'standard::symlink-target', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        const realPath = info.get_symlink_target() ?? this.path;
        this._button = new BulbButton(GLib.path_get_dirname(realPath));
        Main.panel.addToStatusArea(this.uuid, this._button);
    }

    disable() {
        this._button?.destroy();
        this._button = null;
    }
}
