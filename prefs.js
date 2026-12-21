// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from "gi://Adw";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Gtk from "gi://Gtk";

import {ExtensionPreferences, gettext as _} from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";
import {
    DICTIONARIES_KEY, LEGACY_KEYWORDS_KEY, PIN_RANGE, TEST_DICTIONARY_REQUEST_KEY, TEST_NOTIFICATION_DELAY_MS,
    TOKEN_RANGE, addDictionary, canAddDictionary, dictionaryKeywords, dictionaryValues, normalizeTag,
    readDictionaries, readRange,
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

function addDictionaryGroups(page, settings, selectTestDictionary) {
    const group = new Adw.PreferencesGroup({title: _("Keywords by language")});
    const picker = new Adw.ComboRow({title: _("Dictionary")});
    const empty = new Adw.ActionRow({title: _("No languages configured")});
    const enabled = new Adw.SwitchRow({title: _("Enable dictionary")});
    const words = new Adw.PreferencesRow({
        title: _("Words and phrases, separated by commas"),
        activatable: false,
        selectable: false,
    });
    const editor = new Gtk.TextView({
        wrap_mode: Gtk.WrapMode.WORD_CHAR,
        accepts_tab: false,
        top_margin: 8,
        bottom_margin: 8,
        left_margin: 8,
        right_margin: 8,
    });
    const keywords = editor.buffer;
    const scroller = new Gtk.ScrolledWindow({
        child: editor,
        has_frame: true,
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        min_content_height: 104,
    });
    const wordsLabel = new Gtk.Label({label: words.title, xalign: 0, wrap: true, mnemonic_widget: editor});
    const wordsBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 8,
        margin_top: 12,
        margin_bottom: 12,
        margin_start: 12,
        margin_end: 12,
    });
    wordsBox.append(wordsLabel);
    wordsBox.append(scroller);
    words.child = wordsBox;
    const remove = new Gtk.Button({label: _("Remove"), valign: Gtk.Align.CENTER});
    remove.add_css_class("destructive-action");
    enabled.add_suffix(remove);
    const addRow = new Adw.EntryRow({title: _("Language code, e.g. pl")});
    const add = new Gtk.Button({label: _("Add"), valign: Gtk.Align.CENTER});
    addRow.add_suffix(add);
    const addGroup = new Adw.PreferencesGroup({title: _("Add a language")});
    addGroup.add(addRow);
    page.add(addGroup);
    [picker, empty, enabled, words].forEach(row => group.add(row));
    page.add(group);

    const languageNames = new Intl.DisplayNames(undefined, {type: "language"});
    const preferred = GLib.get_language_names()[0]?.split(/[_.@-]/)[0] ?? "en";
    let entries;
    let visible = [];
    let refreshing = false;
    const current = () => visible[picker.selected];

    function updateAddButton() {
        add.sensitive = canAddDictionary(entries, normalizeTag(addRow.text));
    }

    function showSelected() {
        refreshing = true;
        const selected = current();
        enabled.visible = words.visible = Boolean(selected);
        enabled.active = selected?.enabled ?? false;
        const text = selected?.words ?? "";
        if (keywords.text !== text)
            keywords.text = text;
        selectTestDictionary(selected);
        refreshing = false;
    }

    function reload(selectedTag) {
        refreshing = true;
        entries = readDictionaries(settings);
        const previous = visible;
        visible = entries.filter(entry => !entry.removed);
        picker.visible = visible.length > 0;
        empty.visible = !picker.visible;
        if (previous.length !== visible.length || visible.some(({tag}, i) => tag !== previous[i].tag)) {
            const labels = visible.map(({tag}) => {
                const name = tag === "und" ? _("Previous keywords") : languageNames.of(tag);
                return `${name} (${tag})`;
            });
            picker.model = Gtk.StringList.new(labels);
        }
        if (visible.length) {
            const index = visible.findIndex(entry => entry.tag === selectedTag);
            picker.selected = index >= 0 ? index : Math.max(0, visible.findIndex(entry => entry.tag === "en"));
        }
        showSelected();
        updateAddButton();
    }

    function persist(next, selectedTag) {
        refreshing = true;
        const saved = settings.set_value(DICTIONARIES_KEY, new GLib.Variant("a(ssbb)", dictionaryValues(next)));
        reload(selectedTag);
        return saved;
    }

    function updateSelected(change, selectTag = current()?.tag) {
        const tag = current()?.tag;
        const next = readDictionaries(settings);
        const selected = next.find(entry => entry.tag === tag && !entry.removed);
        if (!selected) {
            reload(selectTag ?? preferred);
            return;
        }
        Object.assign(selected, change);
        persist(next, selectTag);
    }

    function addLanguage() {
        const tag = normalizeTag(addRow.text);
        const next = readDictionaries(settings);
        if (addDictionary(next, tag) && persist(next, tag))
            addRow.text = "";
    }

    picker.connect("notify::selected", () => {
        if (!refreshing)
            showSelected();
    });
    enabled.connect("notify::active", () => {
        if (!refreshing && current())
            updateSelected({enabled: enabled.active});
    });
    keywords.connect("changed", () => {
        if (!refreshing && current())
            updateSelected({words: keywords.text});
    });
    remove.connect("clicked", () => {
        updateSelected({removed: true}, preferred);
    });
    addRow.connect("notify::text", updateAddButton);
    addRow.connect("entry-activated", addLanguage);
    add.connect("clicked", addLanguage);
    for (const key of [DICTIONARIES_KEY, LEGACY_KEYWORDS_KEY]) {
        settings.connect(`changed::${key}`, () => {
            if (!refreshing)
                reload(current()?.tag ?? preferred);
        });
    }
    reload(preferred);
}

function request(settings, key) {
    return settings.set_uint(key, (settings.get_uint(key) + 1) >>> 0);
}

function createActionRow(title, subtitle, label, callback) {
    const row = new Adw.ActionRow({title, subtitle});
    const button = new Gtk.Button({label, valign: Gtk.Align.CENTER});
    button.connect("clicked", callback);
    row.add_suffix(button);
    return row;
}

function createTestControls(window, settings) {
    const keywordPicker = new Adw.ComboRow({title: _("Test keyword")});
    const focusHint = _("To test automatic paste, focus a text field before the countdown ends.");
    const row = new Adw.ActionRow({
        title: _("Test notification"),
        subtitle: focusHint,
    });
    const send = new Gtk.Label({label: _("Send test notification")});
    const countdownFormat = _("Sending in %d s");
    const countdown = new Gtk.Label({label: countdownFormat.replace("%d", TEST_NOTIFICATION_DELAY_MS / 1_000)});
    const spinner = new Gtk.Spinner();
    const progress = new Gtk.Box({spacing: 8, halign: Gtk.Align.CENTER});
    progress.append(spinner);
    progress.append(countdown);
    const content = new Gtk.Stack();
    content.add_child(send);
    content.add_child(progress);
    const button = new Gtk.Button({child: content, valign: Gtk.Align.CENTER});
    row.add_suffix(button);
    settings.bind("auto-copy", row, "sensitive", Gio.SettingsBindFlags.GET);

    let timer = 0;
    let dictionary;
    let keywords = [];
    function updateAvailability() {
        const available = Boolean(dictionary?.enabled && keywords.length);
        keywordPicker.sensitive = settings.get_boolean("auto-copy") && available && !timer;
        button.sensitive = available && !timer;
        row.subtitle = available ? focusHint : _("Select an enabled dictionary with at least one keyword.");
    }

    function selectDictionary(entry) {
        const previous = dictionary?.tag === entry?.tag ? keywords[keywordPicker.selected] : undefined;
        const next = entry ? [...new Set(dictionaryKeywords(entry))] : [];
        dictionary = entry;
        if (next.length !== keywords.length || next.some((word, i) => word !== keywords[i])) {
            keywords = next;
            keywordPicker.model = Gtk.StringList.new(keywords);
        }
        if (keywords.length)
            keywordPicker.selected = Math.max(0, keywords.indexOf(previous));
        updateAvailability();
    }

    settings.connect("changed::auto-copy", updateAvailability);
    button.connect("clicked", () => {
        const keyword = keywords[keywordPicker.selected];
        if (timer || !dictionary?.enabled || !keyword)
            return;

        const autoPaste = settings.get_boolean("auto-paste");
        const [serial] = settings.get_value(TEST_DICTIONARY_REQUEST_KEY).deepUnpack();
        const payload = new GLib.Variant("(uss)", [(serial + 1) >>> 0, dictionary.tag, keyword]);
        if (!settings.set_value(TEST_DICTIONARY_REQUEST_KEY, payload) || !autoPaste)
            return;

        const deadline = GLib.get_monotonic_time() + TEST_NOTIFICATION_DELAY_MS * 1_000;
        const update = () => {
            const seconds = Math.ceil((deadline - GLib.get_monotonic_time()) / GLib.USEC_PER_SEC);
            if (seconds > 0) {
                countdown.label = countdownFormat.replace("%d", seconds);
                return GLib.SOURCE_CONTINUE;
            }

            timer = 0;
            content.visible_child = send;
            spinner.stop();
            updateAvailability();
            return GLib.SOURCE_REMOVE;
        };
        update();
        content.visible_child = progress;
        spinner.start();
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1_000, update);
        updateAvailability();
    });
    window.connect("close-request", () => {
        if (timer) {
            GLib.Source.remove(timer);
            timer = 0;
        }
        return false;
    });
    return {keywordPicker, row, selectDictionary};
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
            _("Show the copied code in a notification")));

        const lengths = new Adw.PreferencesGroup({title: _("Code lengths")});
        page.add(lengths);
        createRangeRows(lengths, rangeSettings, PIN_RANGE, [_("Minimum PIN digits"), _("Maximum PIN digits")]);
        createRangeRows(lengths, rangeSettings, TOKEN_RANGE, [_("Minimum token length"), _("Maximum token length")]);
        const test = createTestControls(window, settings);
        addDictionaryGroups(page, settings, test.selectDictionary);

        const state = new Adw.PreferencesGroup({title: _("Troubleshooting")});
        page.add(state);
        state.add(test.keywordPicker);
        state.add(test.row);
        state.add(createActionRow(_("Last copied token"), _("Clear the remembered token so the same code can be copied again"),
            _("Clear"), () => request(settings, "forget-token-request")));
    }
}
