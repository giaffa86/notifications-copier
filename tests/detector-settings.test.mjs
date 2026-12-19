// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";

import {makeDetector} from "../detection.js";
import {
    DICTIONARIES_KEY, PIN_RANGE, TOKEN_RANGE, activeKeywords, addDictionary, canAddDictionary,
    dictionaryValues, normalizeTag, readDictionaries, readRange,
} from "../settings.js";

const original = ["code", "codice", "otp"];
const variant = value => ({deepUnpack: () => value});

function fakeSettings({legacy = original, stored = null, values = {}} = {}) {
    return {
        get_user_value: key => key === DICTIONARIES_KEY && stored !== null ? variant(stored) : null,
        get_strv: () => legacy,
        get_default_value: () => variant(original),
        get_int: key => values[key],
    };
}

test("all seven language dictionaries start enabled", () => {
    const entries = readDictionaries(fakeSettings());
    assert.deepEqual(entries.map(({tag}) => tag).sort(), ["de", "en", "es", "fr", "it", "nl", "pt"]);
    assert.equal(entries.every(({enabled}) => enabled), true);
    assert.ok(activeKeywords(entries).includes("verificatiecode"));
});

test("custom legacy lists retain their active keywords until the user changes them", () => {
    const entries = readDictionaries(fakeSettings({legacy: ["freigabezahl", "test word"]}));
    assert.deepEqual(activeKeywords(entries), ["freigabezahl", "test word"]);
    assert.deepEqual(readDictionaries(fakeSettings({stored: dictionaryValues(entries)})), entries);
    assert.deepEqual(activeKeywords(readDictionaries(fakeSettings({legacy: []}))), []);
});

test("dictionary edits survive removal and restoration", () => {
    const entries = readDictionaries(fakeSettings());
    const tag = normalizeTag(" NL_BE ");
    assert.equal(tag, "nl-be");
    assert.equal(addDictionary(entries, tag), true);
    const custom = entries.at(-1);
    custom.words = "unieke proefterm";
    custom.enabled = false;
    custom.removed = true;
    assert.equal(canAddDictionary(entries, tag), true);
    const saved = readDictionaries(fakeSettings({stored: dictionaryValues(entries)}));
    assert.equal(addDictionary(saved, tag), true);
    assert.deepEqual(saved.at(-1), {tag, words: "unieke proefterm", enabled: false, removed: false});
    assert.equal(addDictionary(saved, tag), false);
    assert.equal(canAddDictionary(saved, "invalid"), false);
});

test("legacy length values are ordered, clamped and may meet at the same value", () => {
    const settings = fakeSettings({values: {
        "pin-min-digits": 99, "pin-max-digits": 3,
        "token-min-length": 8, "token-max-length": 8,
    }});
    assert.deepEqual(readRange(settings, PIN_RANGE), [3, 12]);
    assert.deepEqual(readRange(settings, TOKEN_RANGE), [8, 8]);
});

test("a code next to a keyword wins over unrelated numbers", () => {
    const detect = makeDetector(activeKeywords(readDictionaries(fakeSettings())), [4, 8], [6, 12]);
    assert.equal(detect("Order 789012. Verification code: 012345"), "012345");
    assert.equal(detect("O código de verificação é 543210."), "543210");
    assert.equal(detect("Einmalcode: AB12CD"), "AB12CD");
    assert.equal(detect("Verificatiecode: 123456"), "123456");
    assert.equal(detect("Order 123456 dispatched"), null);
});

test("ambiguous codes, pure numbers outside the PIN range and substring keywords are ignored", () => {
    const detect = makeDetector(["otp", "code", "ticket [access]"], [4, 8], [6, 12]);
    assert.equal(detect("OTP: 123456 and OTP: 654321"), null);
    assert.equal(detect("OTP: 123456 and OTP: 123456"), "123456");
    assert.equal(detect("OTP: 123456789"), null);
    assert.equal(detect("Barcode: 123456"), null);
    assert.equal(detect("Ticket [access]: 654321"), "654321");
});
