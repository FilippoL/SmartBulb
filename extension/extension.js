import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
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

const BulbButton = GObject.registerClass(
class BulbButton extends PanelMenu.Button {
    _init(projectDir) {
        super._init(0.0, 'Smart Bulb');
        this._argv = [`${projectDir}/.venv/bin/python`, `${projectDir}/bulb.py`];
        this._queue = Promise.resolve();
        this._timeouts = new Map();
        this._syncing = false;

        this._icon = new St.Icon({icon_name: 'display-brightness-symbolic', style_class: 'system-status-icon'});
        this.add_child(this._icon);

        this._switch = new PopupMenu.PopupSwitchMenuItem('Bulb', false);
        this._switch.connect('toggled', (_item, on) => this._send(on ? 'on' : 'off'));
        this.menu.addMenuItem(this._switch);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._brightness = this._addSlider('Brightness', v => ['brightness', Math.max(1, Math.round(v * 100))]);
        this._temp = this._addSlider('Temperature', v => ['temp', Math.round(TEMP_MIN + v * (TEMP_MAX - TEMP_MIN))]);
        this._hue = this._addSlider('Colour', v => ['hue', Math.round(v * 359)]);

        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._send('state');
        });
        this._send('state');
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
        this._hue.value = s.hue / 359;
        this._syncing = false;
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
