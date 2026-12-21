// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from "gi://GLib";
import St from "gi://St";

import * as Main from "resource:///org/gnome/shell/ui/main.js";
import * as MessageTray from "resource:///org/gnome/shell/ui/messageTray.js";
import {Extension, gettext as _} from "resource:///org/gnome/shell/extensions/extension.js";

import {FocusedPaste} from "./autoPaste.js";
import {makeDetector} from "./detection.js";
import {
    DICTIONARIES_KEY, LEGACY_KEYWORDS_KEY, PIN_RANGE, TEST_DICTIONARY_REQUEST_KEY, TEST_NOTIFICATION_DELAY_MS,
    TOKEN_RANGE, activeKeywords, dictionaryKeywords, readDictionaries, readRange,
} from "./settings.js";

const DUPLICATE_WINDOW = 90 * GLib.USEC_PER_SEC;
const confirmations = new WeakSet();
const testNotifications = new WeakSet();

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
            this._settings.connect("changed::test-notification-request", () => this._scheduleTest()),
            this._settings.connect(`changed::${TEST_DICTIONARY_REQUEST_KEY}`, () => {
                const [, tag, keyword] = this._settings.get_value(TEST_DICTIONARY_REQUEST_KEY).deepUnpack();
                this._scheduleTest({tag, keyword});
            }));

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
        if (!notification || confirmations.has(notification) || !this._settings.get_boolean("auto-copy"))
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
            const report = testNotifications.has(notification)
                ? reason => console.warn(`Notifications Copier: automatic paste test: ${reason}`)
                : undefined;
            this._paste.paste(token, current, report).then(pasted => {
                if (current())
                    this._notify(token, pasted);
            });
        } else {
            this._notify(token, false);
        }
    }

    _notify(token, pasted) {
        if (!this._settings.get_boolean("show-confirmation") || Main.sessionMode.isLocked)
            return;

        const source = MessageTray.getSystemSource();
        const notification = new MessageTray.Notification({
            source,
            title: pasted ? _("Code pasted into the focused field") : _("Token Copied"),
            body: token,
            isTransient: true,
            privacyScope: MessageTray.PrivacyScope.USER,
        });
        confirmations.add(notification);
        source.addNotification(notification);
    }

    _scheduleTest(selection) {
        if (this._testTimer) {
            GLib.Source.remove(this._testTimer);
            this._testTimer = 0;
        }
        if (!this._settings.get_boolean("auto-paste")) {
            this._sendTestNotification(selection);
            return;
        }

        this._testTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TEST_NOTIFICATION_DELAY_MS, () => {
            this._testTimer = 0;
            this._sendTestNotification(selection);
            return GLib.SOURCE_REMOVE;
        });
    }

    _sendTestNotification(selection) {
        if (this._settings.get_boolean("auto-copy") && !Main.sessionMode.isLocked) {
            const dictionaries = readDictionaries(this._settings).filter(entry => entry.enabled && !entry.removed);
            const words = selection
                ? dictionaries.filter(({tag}) => tag === selection.tag).flatMap(dictionaryKeywords)
                : dictionaries.flatMap(dictionaryKeywords);
            const keyword = selection ? selection.keyword : words[0];
            if (!words.includes(keyword))
                return;

            const [min, max] = readRange(this._settings, PIN_RANGE);
            const digits = Math.max(min, Math.min(6, max));
            const first = 10 ** (digits - 1);
            const count = first * 9;
            const offset = Math.floor(Math.random() * count);
            const candidate = String(first + offset);
            const sample = candidate === this._lastToken ? String(first + (offset + 1) % count) : candidate;
            const source = MessageTray.getSystemSource();
            const notification = new MessageTray.Notification({
                source,
                title: _("Test notification"),
                body: `${keyword}: ${sample}`,
                isTransient: true,
                privacyScope: MessageTray.PrivacyScope.USER,
            });
            testNotifications.add(notification);
            source.addNotification(notification);
        }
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
