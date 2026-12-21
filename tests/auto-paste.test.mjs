// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../autoPaste.js", import.meta.url), "utf8")
    .replace(/^import .+\n/gm, "").replace("export class FocusedPaste", "class FocusedPaste");

async function fixture() {
    let focusEvent;
    let windowChanged;
    const presses = [];
    const window = {
        get_pid: () => 55,
        get_sandboxed_app_id: () => state.sandboxedApp,
        get_gtk_unique_bus_name: () => state.gtkBusName,
    };
    const display = {
        focus_window: window,
        connect: (_signal, handler) => { windowChanged = handler; return 1; },
        disconnect: () => { windowChanged = null; },
    };
    const state = {
        pid: 55, role: 4, states: [(1 << 7) | (1 << 12) | (1 << 24), 0],
        clipboard: "654321", purpose: 0, hints: 0, modifiers: 0, locked: false, duringClipboard: null,
        sandboxedApp: null, gtkBusName: null, gtkBusPid: 0,
    };
    const reply = (name, value, callback, bus) => queueMicrotask(() => callback(bus, {name, value}));
    const bus = {
        call(_name, _path, _iface, method, _args, _signature, _flags, _timeout, _cancel, cb) {
            const values = {
                RegisterEvent: [], GetConnectionUnixProcessID: [state.pid],
                GetRole: [state.role], GetState: [state.states],
            };
            reply(method, values[method], cb, this);
        },
        call_finish: result => ({deepUnpack: () => result.value}),
        set_exit_on_close: () => {},
        signal_subscribe: (...args) => { focusEvent = args.at(-1); return 1; },
        signal_unsubscribe: () => { focusEvent = null; },
        close: () => {},
    };
    class Cancellable {
        is_cancelled() { return this.cancelled ?? false; }
        cancel() { this.cancelled = true; }
    }
    const context = {
        Atspi: {
            Role: {ENTRY: 4, TEXT: 5, PARAGRAPH: 6, DOCUMENT_TEXT: 7},
            StateType: {FOCUSED: 12, EDITABLE: 7, ENABLED: 8, SENSITIVE: 24, READ_ONLY: 43},
        },
        Clutter: {
            ModifierType: {SHIFT_MASK: 1, CONTROL_MASK: 4, MOD1_MASK: 8, SUPER_MASK: 64, META_MASK: 128},
            InputContentPurpose: {NORMAL: 0, PASSWORD: 8},
            InputContentHintFlags: {SENSITIVE_DATA: 128, HIDDEN_TEXT: 64},
            InputDeviceType: {KEYBOARD_DEVICE: 1},
            KeyState: {PRESSED: 1, RELEASED: 0},
            KEY_Control_L: "Control",
            KEY_v: "v",
        },
        Gio: {
            Cancellable, DBusConnectionFlags: {AUTHENTICATION_CLIENT: 1, MESSAGE_BUS_CONNECTION: 2},
            DBusCallFlags: {NONE: 0}, DBusSignalFlags: {NONE: 0},
            DBusConnection: {
                new_for_address: (_address, _flags, _observer, _cancel, cb) => reply("address", bus, cb, null),
                new_for_address_finish: result => result.value,
            },
            DBus: {session: {
                call: (...args) => {
                    const method = args[3];
                    const value = method === "GetAddress" ? ["unix:path=/dummy"] : [state.gtkBusPid];
                    reply(method, value, args.at(-1), bus);
                },
            }},
        },
        GLib: {Variant: class {}, get_monotonic_time: () => 1_000_000},
        St: {
            ClipboardType: {CLIPBOARD: 1},
            Clipboard: {get_default: () => ({
                get_text(_type, callback) {
                    state.duringClipboard?.();
                    callback(null, state.clipboard);
                },
            })},
        },
        Main: {
            sessionMode: {get isLocked() { return state.locked; }},
            overview: {visible: false},
            inputMethod: {
                get content_purpose() { return state.purpose; },
                get content_hints() { return state.hints; },
            },
        },
        global: {
            display,
            get_pointer: () => [0, 0, state.modifiers],
            stage: {
                get_key_focus: () => null,
                context: {get_backend: () => ({get_default_seat: () => ({
                    create_virtual_device: () => ({notify_keyval: (_time, key, keyState) => presses.push([key, keyState])}),
                })})},
            },
        },
    };
    const FocusedPaste = vm.runInNewContext(source + "\nFocusedPaste;", context);
    const paste = new FocusedPaste();
    await new Promise(resolve => setImmediate(resolve));
    const focus = detail => focusEvent(bus, ":1.3", "/org/a11y/atspi/accessible/4", null, null,
        {get_child_value: () => ({get_int32: () => detail})});
    return {paste, state, presses, focus, windowChanged};
}

test("sends a complete Ctrl+V chord to a GTK 4 editor without the ENABLED state", async () => {
    const {paste, focus, presses} = await fixture();
    assert.equal(await paste.paste("654321", () => true), false);
    focus(1);
    assert.equal(await paste.paste("654321", () => true), true);
    assert.deepEqual(presses, [["Control", 1], ["v", 1], ["v", 0], ["Control", 0]]);
    paste.destroy();
});

test("falls back to clipboard when the target or clipboard changes", async () => {
    const {paste, state, presses, focus, windowChanged} = await fixture();
    focus(1);
    state.duringClipboard = windowChanged;
    assert.equal(await paste.paste("654321", () => true), false);
    focus(1);
    state.duringClipboard = null;
    state.clipboard = "something newer";
    assert.equal(await paste.paste("654321", () => true), false);
    state.clipboard = "654321";
    assert.equal(await paste.paste("654321", () => false), false);
    assert.deepEqual(presses, []);
    paste.destroy();
});

test("accepts a sandboxed GTK window only when its D-Bus proxy matches the accessible field", async () => {
    const {paste, state, presses, focus} = await fixture();
    focus(1);
    state.pid = 70;
    state.gtkBusName = ":1.4";
    state.gtkBusPid = 70;
    assert.equal(await paste.paste("654321", () => true), false);
    state.sandboxedApp = "org.gnome.TextEditor";
    state.gtkBusPid = 71;
    assert.equal(await paste.paste("654321", () => true), false);
    assert.deepEqual(presses, []);
    state.gtkBusPid = 70;
    assert.equal(await paste.paste("654321", () => true), true);
    assert.deepEqual(presses, [["Control", 1], ["v", 1], ["v", 0], ["Control", 0]]);
    paste.destroy();
});

test("rejects password roles, read-only fields, other processes, active modifiers and locked sessions", async () => {
    const {paste, state, presses, focus} = await fixture();
    focus(1);
    const [editableStates] = state.states;
    const blocked = [
        ["role", 99], ["states", [1 << 12, 0]], ["states", [editableStates & ~(1 << 24), 0]],
        ["states", [editableStates, 1 << (43 - 32)]], ["pid", 999],
        ["purpose", 8], ["hints", 64], ["hints", 128], ["modifiers", 4], ["locked", true],
    ];
    for (const [key, value] of blocked) {
        const saved = state[key];
        state[key] = value;
        assert.equal(await paste.paste("654321", () => true), false, key);
        state[key] = saved;
    }
    assert.deepEqual(presses, []);
    paste.destroy();
    assert.equal(await paste.paste("654321", () => true), false);
});
