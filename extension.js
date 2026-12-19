// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from "gi://GLib";
import St from "gi://St";

import * as Main from "resource:///org/gnome/shell/ui/main.js";
import {Extension, gettext as _} from "resource:///org/gnome/shell/extensions/extension.js";

import {FocusedPaste} from "./autoPaste.js";
import {makeDetector} from "./detection.js";
import {DICTIONARIES_KEY, LEGACY_KEYWORDS_KEY, PIN_RANGE, TOKEN_RANGE, activeKeywords, readDictionaries, readRange} from "./settings.js";

const DUPLICATE_WINDOW = 90 * GLib.USEC_PER_SEC;

export default class NotificationsCopierExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._watchedSources = new Set();
        this._delivery = 0;
        this._testTimer = 0;
        this._lastToken = null;
        this._lastAt = 0;
        this._paste = null;
        this._settings.reset("last-copied-token");
        this._refreshDetector();
        this._syncPaste();

        const detectionKeys = [DICTIONARIES_KEY, LEGACY_KEYWORDS_KEY, PIN_RANGE.minKey, PIN_RANGE.maxKey,
            TOKEN_RANGE.minKey, TOKEN_RANGE.maxKey];
        this._settingsSignals = detectionKeys.map(key =>
            this._settings.connect(`changed::${key}`, () => this._refreshDetector()));
        this._settingsSignals.push(
            this._settings.connect("changed::auto-copy", () => this._syncPaste()),
            this._settings.connect("changed::auto-paste", () => this._syncPaste()),
            this._settings.connect("changed::forget-token-request", () => {
                this._lastToken = null;
            }),
            this._settings.connect("changed::test-notification-request", () => this._scheduleTest()));

        Main.messageTray.connectObject("source-added", (_tray, source) => this._watchSource(source), this);
        for (const source of Main.messageTray.getSources())
            this._watchSource(source);
    }

    _refreshDetector() {
        this._detect = makeDetector(activeKeywords(readDictionaries(this._settings)),
            readRange(this._settings, PIN_RANGE), readRange(this._settings, TOKEN_RANGE));
    }

    _syncPaste() {
        if (this._settings.get_boolean("auto-copy") && this._settings.get_boolean("auto-paste"))
            this._paste ??= new FocusedPaste();
        else if (this._paste) {
            this._paste.destroy();
            this._paste = null;
        }
    }

    _watchSource(source) {
        if (!source || this._watchedSources.has(source))
            return;

        source.connectObject("notification-added", (_source, notification) => this._process(notification), this);
        source.connectObject("destroy", () => {
            source.disconnectObject(this);
            this._watchedSources.delete(source);
        }, this);
        this._watchedSources.add(source);
    }

    _process(notification) {
        if (!notification || !this._settings.get_boolean("auto-copy"))
            return;

        const title = notification.title || notification._title || "";
        const body = notification.body || notification.bannerBodyText ||
            notification._body || notification._bannerBodyText || "";
        const token = this._detect(`${title} ${body}`);
        const now = GLib.get_monotonic_time();
        if (!token || (this._lastToken === token && now - this._lastAt < DUPLICATE_WINDOW))
            return;

        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, token);
        this._lastToken = token;
        this._lastAt = now;
        const delivery = ++this._delivery;
        const settings = this._settings;
        const current = () => this._settings === settings && this._delivery === delivery && settings.get_boolean("auto-copy");
        if (this._paste) {
            this._paste.paste(token, current).then(pasted => {
                if (current())
                    this._notify(pasted);
            });
        } else {
            this._notify(false);
        }
    }

    _notify(pasted) {
        if (this._settings.get_boolean("show-confirmation"))
            Main.notify(pasted ? _("Code pasted into the focused field") : _("Token Copied"));
    }

    _scheduleTest() {
        if (this._testTimer)
            GLib.Source.remove(this._testTimer);
        this._testTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5_000, () => {
            this._testTimer = 0;
            if (this._settings.get_boolean("auto-copy") && !Main.sessionMode.isLocked) {
                const sample = String(Math.floor(Math.random() * 900_000) + 100_000);
                Main.notify(_("Test notification"), `OTP: ${sample}`);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        Main.messageTray.disconnectObject(this);
        for (const source of this._watchedSources)
            source.disconnectObject(this);
        this._watchedSources = null;

        for (const handler of this._settingsSignals)
            this._settings.disconnect(handler);
        this._settingsSignals = null;
        if (this._testTimer)
            GLib.Source.remove(this._testTimer);
        this._testTimer = 0;
        this._paste?.destroy();
        this._paste = null;
        this._settings = null;
        this._detect = null;
        this._lastToken = null;
        this._delivery++;
    }
}
