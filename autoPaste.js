// SPDX-License-Identifier: GPL-3.0-or-later

import Atspi from "gi://Atspi";
import Clutter from "gi://Clutter";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import St from "gi://St";

import * as Main from "resource:///org/gnome/shell/ui/main.js";

const REGISTRY = "org.a11y.atspi.Registry";
const REGISTRY_PATH = "/org/a11y/atspi/registry";
const FOCUS_EVENT = "object:state-changed:focused";
const ACCESSIBLE = "org.a11y.atspi.Accessible";
const EDITABLE_ROLES = new Set([Atspi.Role.ENTRY, Atspi.Role.TEXT, Atspi.Role.PARAGRAPH, Atspi.Role.DOCUMENT_TEXT]);
// GTK 4 reports whether a field accepts input through SENSITIVE.
const REQUIRED_STATES = [Atspi.StateType.FOCUSED, Atspi.StateType.EDITABLE, Atspi.StateType.SENSITIVE];
const MODIFIERS = Clutter.ModifierType.SHIFT_MASK | Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.META_MASK;

function call(bus, name, path, iface, method, params, cancellable, timeout = 250) {
    return new Promise((resolve, reject) => {
        bus.call(name, path, iface, method, params, null, Gio.DBusCallFlags.NONE,
            timeout, cancellable, (connection, result) => {
                try {
                    resolve(connection.call_finish(result).deepUnpack());
                } catch (error) {
                    reject(error);
                }
            });
    });
}

function openAccessibilityBus(address, cancellable) {
    const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;
    return new Promise((resolve, reject) => {
        Gio.DBusConnection.new_for_address(address, flags, null, cancellable, (_source, result) => {
            try {
                resolve(Gio.DBusConnection.new_for_address_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

function hasState(words, state) {
    return Boolean(words[state >>> 5] & (1 << (state & 31)));
}

async function connectionPid(bus, name, cancellable) {
    const [pid] = await call(bus, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
        "GetConnectionUnixProcessID", new GLib.Variant("(s)", [name]), cancellable);
    return pid;
}

async function belongsToWindow(pid, window, cancellable) {
    if (pid <= 0)
        return false;
    if (pid === window.get_pid())
        return true;

    // Flatpak can proxy both the GTK session bus connection and the AT-SPI connection.
    const gtkBusName = window.get_sandboxed_app_id() && window.get_gtk_unique_bus_name();
    return Boolean(gtkBusName?.startsWith(":")) &&
        pid === await connectionPid(Gio.DBus.session, gtkBusName, cancellable);
}

function canUseWindow() {
    const shellFocus = global.stage.get_key_focus();
    const purpose = Main.inputMethod?.content_purpose;
    const hints = Main.inputMethod?.content_hints ?? 0;
    return !Main.sessionMode.isLocked && !Main.overview.visible &&
        (!shellFocus || shellFocus === global.stage) &&
        purpose !== Clutter.InputContentPurpose.PASSWORD &&
        !(hints & (Clutter.InputContentHintFlags.SENSITIVE_DATA | Clutter.InputContentHintFlags.HIDDEN_TEXT));
}

export class FocusedPaste {
    constructor() {
        this._cancellable = new Gio.Cancellable();
        this._bus = null;
        this._subscription = 0;
        this._keyboard = null;
        this._focus = null;
        this._busStatus = "connecting to the accessibility bus";
        this._windowSignal = global.display.connect("notify::focus-window", () => {
            this._focus = null;
        });
        this._connect();
    }

    async _connect() {
        try {
            const [address] = await call(Gio.DBus.session, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus",
                "GetAddress", null, this._cancellable, 1500);
            this._busStatus = "opening the accessibility bus";
            const bus = await openAccessibilityBus(address, this._cancellable);
            bus.set_exit_on_close(false);
            if (this._cancellable.is_cancelled()) {
                bus.close(null, null);
                return;
            }

            this._bus = bus;
            this._busStatus = "registering for accessibility focus events";
            this._subscription = bus.signal_subscribe(null, "org.a11y.atspi.Event.Object", "StateChanged",
                null, "focused", Gio.DBusSignalFlags.NONE, (_bus, sender, path, _iface, _signal, parameters) => {
                    const gainedFocus = parameters.get_child_value(1).get_int32();
                    if (gainedFocus)
                        this._focus = {sender, path, window: global.display.focus_window};
                    else if (this._focus?.sender === sender && this._focus.path === path)
                        this._focus = null;
                });
            await call(bus, REGISTRY, REGISTRY_PATH, REGISTRY, "RegisterEvent",
                new GLib.Variant("(sass)", [FOCUS_EVENT, [], ""]), this._cancellable, 1000);
            this._busStatus = "ready";
        } catch (error) {
            this._busStatus = `failed while ${this._busStatus} (${error.name})`;
            this._closeBus();
        }
    }

    async paste(token, stillCurrent, report) {
        const focus = this._focus;
        const bus = this._bus;
        const startedAt = GLib.get_monotonic_time();
        const skip = reason => {
            report?.(reason);
            return false;
        };
        let operation = "checking GNOME focus";
        const live = () => !this._cancellable.is_cancelled() && this._focus === focus &&
            focus.window === global.display.focus_window && canUseWindow() && stillCurrent() &&
            GLib.get_monotonic_time() - startedAt < 700_000;

        try {
            if (!bus || this._busStatus !== "ready")
                return skip(this._busStatus);
            if (!focus?.window || focus.window !== global.display.focus_window)
                return skip("no accessibility focus event for the active window");
            if (!canUseWindow())
                return skip("GNOME focus or input purpose does not allow paste");
            operation = "verifying the accessible field";
            const query = method => call(bus, focus.sender, focus.path, ACCESSIBLE, method, null, this._cancellable);
            const [pid, [role], [states]] = await Promise.all([
                connectionPid(bus, focus.sender, this._cancellable),
                query("GetRole"),
                query("GetState"),
            ]);
            if (!live())
                return skip("focus changed or verification expired");
            if (!EDITABLE_ROLES.has(role))
                return skip(`accessible role ${role} is not an allowed text field`);
            if (hasState(states, Atspi.StateType.READ_ONLY) ||
                !REQUIRED_STATES.every(state => hasState(states, state)))
                return skip("accessible field is not focused, editable and sensitive");
            operation = "matching the accessible field to the active window";
            if (!await belongsToWindow(pid, focus.window, this._cancellable))
                return skip("accessible field belongs to a different process");
            if (!live())
                return skip("focus changed or verification expired while matching the active window");

            operation = "checking clipboard ownership and focus";
            const clipboard = St.Clipboard.get_default();
            const clipboardText = await new Promise(resolve => {
                clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text));
            });
            if (clipboardText !== token)
                return skip("clipboard content changed or could not be read");
            if (!live())
                return skip("focus changed or verification expired during clipboard check");
            if (global.get_pointer()[2] & MODIFIERS)
                return skip("a modifier key is held");

            operation = "sending Ctrl+V";
            this._keyboard ??= global.stage.context.get_backend().get_default_seat()
                .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            const time = GLib.get_monotonic_time();
            this._keyboard.notify_keyval(time, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
            try {
                this._keyboard.notify_keyval(time, Clutter.KEY_v, Clutter.KeyState.PRESSED);
            } finally {
                this._keyboard.notify_keyval(time, Clutter.KEY_v, Clutter.KeyState.RELEASED);
                this._keyboard.notify_keyval(time, Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
            }
            report?.("Ctrl+V sent");
            return true;
        } catch (error) {
            return skip(`failed while ${operation} (${error.name})`);
        }
    }

    _closeBus() {
        if (this._bus) {
            if (this._subscription)
                this._bus.signal_unsubscribe(this._subscription);
            this._bus.close(null, null);
            this._bus = null;
            this._subscription = 0;
        }
        this._focus = null;
    }

    destroy() {
        this._cancellable.cancel();
        global.display.disconnect(this._windowSignal);
        this._closeBus();
        this._keyboard = null;
    }
}
