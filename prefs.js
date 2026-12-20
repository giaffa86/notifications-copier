// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from "gi://Adw";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Gtk from "gi://Gtk";

import {ExtensionPreferences, gettext as _} from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";
import {
    DICTIONARIES_KEY, LEGACY_KEYWORDS_KEY, PIN_RANGE, TOKEN_RANGE, addDictionary,
    canAddDictionary, dictionaryValues, normalizeTag, readDictionaries, readRange,
} from "./settings.js";

function resetButton(callback) {
    const button = new Gtk.Button({
        icon_name: "edit-undo-symbolic",
        valign: Gtk.Align.CENTER,
        tooltip_text: _("Reset to default"),
    });
    button.connect("clicked", callback);
    return button;
}

function createSwitchRow(settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, "active", Gio.SettingsBindFlags.DEFAULT | Gio.SettingsBindFlags.NO_SENSITIVITY);
    const reset = resetButton(() => settings.reset(key));
    const sync = () => {
        reset.sensitive = settings.get_user_value(key) !== null;
    };
    settings.connect(`changed::${key}`, sync);
    sync();
    row.add_suffix(reset);
    return row;
}

function createRangeRows(group, settings, range, titles) {
    const {minKey, maxKey, floor, ceiling} = range;
    const rows = titles.map(title => new Adw.SpinRow({
        title,
        adjustment: new Gtk.Adjustment({lower: floor, upper: ceiling, step_increment: 1, page_increment: 2}),
    }));
    const [min, max] = rows;
    const keys = [minKey, maxKey];
    let updating = false;
    const defaults = keys.map(key => settings.get_default_value(key).deepUnpack());
    const resets = keys.map((key, index) => resetButton(() => {
        rows[index].value = index === 0 ? Math.min(defaults[index], max.value) : Math.max(defaults[index], min.value);
    }));

    const sync = () => {
        if (updating)
            return;
        updating = true;
        const [lower, upper] = readRange(settings, range);
        min.adjustment.upper = ceiling;
        max.adjustment.lower = floor;
        min.value = lower;
        max.value = upper;
        min.adjustment.upper = upper;
        max.adjustment.lower = lower;
        keys.forEach((key, index) => {
            resets[index].sensitive = settings.get_user_value(key) !== null &&
                rows[index].value !== (index === 0 ? Math.min(defaults[index], upper) : Math.max(defaults[index], lower));
        });
        updating = false;
    };

    rows.forEach((row, index) => {
        row.add_suffix(resets[index]);
        row.connect("notify::value", () => {
            if (updating)
                return;
            updating = true;
            keys.forEach((key, i) => {
                const value = Math.round(rows[i].value);
                if (value === defaults[i])
                    settings.reset(key);
                else
                    settings.set_int(key, value);
            });
            settings.apply();
            updating = false;
            sync();
        });
        settings.connect(`changed::${keys[index]}`, sync);
        group.add(row);
    });
    sync();
}

function createDictionariesGroup(window, settings) {
    const group = new Adw.PreferencesGroup({title: _("Keywords by language")});
    const picker = new Adw.ComboRow({title: _("Dictionary")});
    const empty = new Adw.ActionRow({title: _("No languages configured")});
    const enabled = new Adw.SwitchRow({title: _("Enable dictionary")});
    const words = new Adw.EntryRow({title: _("Words and phrases, separated by commas")});
    const remove = new Gtk.Button({label: _("Remove"), valign: Gtk.Align.CENTER});
    remove.add_css_class("destructive-action");
    enabled.add_suffix(remove);
    const addRow = new Adw.EntryRow({title: _("Language code, e.g. pl")});
    const add = new Gtk.Button({label: _("Add"), valign: Gtk.Align.CENTER});
    addRow.add_suffix(add);
    const actions = new Adw.ActionRow({title: _("Dictionary changes")});
    const revert = new Gtk.Button({label: _("Revert Changes"), valign: Gtk.Align.CENTER});
    const save = new Gtk.Button({label: _("Save Dictionaries"), valign: Gtk.Align.CENTER});
    save.add_css_class("suggested-action");
    actions.add_suffix(revert);
    actions.add_suffix(save);
    [picker, empty, enabled, words, addRow, actions].forEach(row => group.add(row));

    const languageNames = new Intl.DisplayNames(undefined, {type: "language"});
    const preferred = GLib.get_language_names()[0]?.split(/[_.@-]/)[0] ?? "en";
    let entries;
    let saved;
    let visible;
    let refreshing = false;
    const current = () => visible[picker.selected];
    const serialize = value => JSON.stringify(dictionaryValues(value));

    function updateActions() {
        add.sensitive = canAddDictionary(entries, normalizeTag(addRow.text));
        save.sensitive = revert.sensitive = serialize(entries) !== saved;
    }

    function showSelected() {
        refreshing = true;
        const selected = current();
        enabled.visible = words.visible = Boolean(selected);
        enabled.active = selected?.enabled ?? false;
        words.text = selected?.words ?? "";
        refreshing = false;
    }

    function refresh(selectedTag) {
        refreshing = true;
        visible = entries.filter(entry => !entry.removed);
        picker.visible = visible.length > 0;
        empty.visible = !picker.visible;
        const labels = visible.map(({tag}) => {
            const name = tag === "und" ? _("Previous keywords") : languageNames.of(tag);
            return `${name} (${tag})`;
        });
        picker.model = Gtk.StringList.new(labels);
        if (visible.length) {
            const index = visible.findIndex(entry => entry.tag === selectedTag);
            picker.selected = index >= 0 ? index : Math.max(0, visible.findIndex(entry => entry.tag === "en"));
        }
        showSelected();
        updateActions();
    }

    function reload(tag) {
        entries = readDictionaries(settings);
        saved = serialize(entries);
        refresh(tag);
    }

    function addLanguage() {
        const tag = normalizeTag(addRow.text);
        if (!addDictionary(entries, tag))
            return;
        addRow.text = "";
        refresh(tag);
    }

    picker.connect("notify::selected", () => {
        if (!refreshing)
            showSelected();
    });
    enabled.connect("notify::active", () => {
        if (!refreshing && current()) {
            current().enabled = enabled.active;
            updateActions();
        }
    });
    words.connect("notify::text", () => {
        if (!refreshing && current()) {
            current().words = words.text;
            updateActions();
        }
    });
    remove.connect("clicked", () => {
        const selected = current();
        if (selected) {
            selected.removed = true;
            refresh(preferred);
        }
    });
    addRow.connect("notify::text", updateActions);
    addRow.connect("entry-activated", addLanguage);
    add.connect("clicked", addLanguage);
    revert.connect("clicked", () => reload(current()?.tag ?? preferred));
    save.connect("clicked", () => {
        if (serialize(readDictionaries(settings)) !== saved) {
            window.add_toast(new Adw.Toast({title: _("Dictionaries changed elsewhere. Revert to load the saved version.")}));
            return;
        }
        settings.set_value(DICTIONARIES_KEY, new GLib.Variant("a(ssbb)", dictionaryValues(entries)));
        reload(current()?.tag ?? preferred);
    });
    for (const key of [DICTIONARIES_KEY, LEGACY_KEYWORDS_KEY]) {
        settings.connect(`changed::${key}`, () => {
            if (serialize(entries) === saved)
                reload(current()?.tag ?? preferred);
        });
    }
    reload(preferred);
    return group;
}

function request(settings, key) {
    settings.set_uint(key, (settings.get_uint(key) + 1) >>> 0);
}

function createActionRow(title, subtitle, label, callback) {
    const row = new Adw.ActionRow({title, subtitle});
    const button = new Gtk.Button({label, valign: Gtk.Align.CENTER});
    button.connect("clicked", callback);
    row.add_suffix(button);
    return row;
}

export default class NotificationsCopierPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const rangeSettings = this.getSettings();
        rangeSettings.delay();
        window.search_enabled = true;

        const page = new Adw.PreferencesPage({title: _("General"), icon_name: "dialog-information-symbolic"});
        window.add(page);
        const behaviour = new Adw.PreferencesGroup({
            title: _("Behaviour"),
            description: _("Configure automatic token detection and copying"),
        });
        page.add(behaviour);
        behaviour.add(createSwitchRow(settings, "auto-copy", _("Auto-copy tokens"),
            _("Automatically copy detected tokens and PINs to the clipboard")));
        const autoPaste = createSwitchRow(settings, "auto-paste", _("Paste into the focused text field"),
            _("Use automatic paste only when an editable field can be verified"));
        settings.bind("auto-copy", autoPaste, "sensitive", Gio.SettingsBindFlags.GET);
        behaviour.add(autoPaste);
        behaviour.add(createSwitchRow(settings, "show-confirmation", _("Show confirmation"),
            _("Show a notification when a token is copied to the clipboard")));

        const lengths = new Adw.PreferencesGroup({title: _("Code lengths")});
        page.add(lengths);
        createRangeRows(lengths, rangeSettings, PIN_RANGE, [_("Minimum PIN digits"), _("Maximum PIN digits")]);
        createRangeRows(lengths, rangeSettings, TOKEN_RANGE, [_("Minimum token length"), _("Maximum token length")]);
        page.add(createDictionariesGroup(window, settings));

        const state = new Adw.PreferencesGroup({title: _("Troubleshooting")});
        page.add(state);
        const test = createActionRow(_("Test notification"), _("After sending, focus a text field within five seconds."),
            _("Send test notification"), () => request(settings, "test-notification-request"));
        settings.bind("auto-copy", test, "sensitive", Gio.SettingsBindFlags.GET);
        state.add(test);
        state.add(createActionRow(_("Last copied token"), _("Clear the remembered token so the same code can be copied again"),
            _("Clear"), () => request(settings, "forget-token-request")));
    }
}
