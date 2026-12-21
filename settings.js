// SPDX-License-Identifier: GPL-3.0-or-later

export const DICTIONARIES_KEY = "keyword-dictionaries";
export const LEGACY_KEYWORDS_KEY = "token-keywords";
export const TEST_NOTIFICATION_DELAY_MS = 5_000;
export const TEST_DICTIONARY_REQUEST_KEY = "test-dictionary-request";
export const PIN_RANGE = {minKey: "pin-min-digits", maxKey: "pin-max-digits", floor: 3, ceiling: 12};
export const TOKEN_RANGE = {minKey: "token-min-length", maxKey: "token-max-length", floor: 4, ceiling: 128};

const dictionaries = [
    ["it", "codice di verifica, codice di accesso, codice di sicurezza, codice di autenticazione, codice di conferma, codice monouso, codice temporaneo, codice, otp, pin, token"],
    ["en", "verification code, security code, sign-in code, sign in code, login code, access code, authentication code, confirmation code, one-time code, one-time password, passcode, authcode, auth code, code, otp, pin, token"],
    ["es", "código de verificación, código de acceso, código de seguridad, código de un solo uso, código, otp, pin"],
    ["fr", "code de vérification, code de sécurité, code de connexion, code à usage unique, code, otp, pin"],
    ["de", "Bestätigungscode, Sicherheitscode, Anmeldecode, Einmalcode, Verifizierungscode, Einmalpasswort, Code, otp, pin"],
    ["pt", "código de verificação, código de acesso, código de segurança, código de uso único, código, otp, pin"],
    ["nl", "verificatiecode, beveiligingscode, inlogcode, toegangscode, eenmalige code, code, otp, pin"],
];

export function readDictionaries(settings) {
    const stored = settings.get_user_value(DICTIONARIES_KEY);
    if (stored) {
        return stored.deepUnpack().map(([tag, words, enabled, removed]) =>
            ({tag, words, enabled, removed}));
    }

    const legacy = settings.get_strv(LEGACY_KEYWORDS_KEY);
    const defaults = settings.get_default_value(LEGACY_KEYWORDS_KEY).deepUnpack();
    const customized = JSON.stringify(legacy) !== JSON.stringify(defaults);
    const entries = dictionaries.map(([tag, words]) => ({tag, words, enabled: !customized, removed: false}));
    if (customized)
        entries.push({tag: "und", words: legacy.join(", "), enabled: true, removed: false});
    return entries;
}

export function dictionaryValues(entries) {
    return entries.map(({tag, words, enabled, removed}) => [tag, words, enabled, removed]);
}

export function dictionaryKeywords(entry) {
    return entry.words.split(",").map(word => word.trim()).filter(Boolean);
}

export function activeKeywords(entries) {
    return [...new Set(entries.filter(item => item.enabled && !item.removed)
        .flatMap(dictionaryKeywords).map(word => word.toLowerCase()))];
}

export function normalizeTag(tag) {
    return tag.trim().toLowerCase().replaceAll("_", "-");
}

export function canAddDictionary(entries, tag) {
    return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(tag) && tag.length <= 35 &&
        !entries.some(item => item.tag === tag && !item.removed);
}

export function addDictionary(entries, tag) {
    if (!canAddDictionary(entries, tag))
        return false;
    const existing = entries.find(item => item.tag === tag);
    if (existing)
        existing.removed = false;
    else
        entries.push({tag, words: "", enabled: true, removed: false});
    return true;
}

export function readRange(settings, {minKey, maxKey, floor, ceiling}) {
    const min = settings.get_int(minKey);
    const max = settings.get_int(maxKey);
    const clamp = value => Math.max(floor, Math.min(ceiling, value));
    return [clamp(Math.min(min, max)), clamp(Math.max(min, max))];
}
