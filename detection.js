// SPDX-License-Identifier: GPL-3.0-or-later

const left = "(?<![\\p{L}\\p{N}_])";
const right = "(?![\\p{L}\\p{N}_])";
const separator = "[\\s:=：–—-]*";
const connector = "(?:(?:è|is|es|est|ist|é|van)\\b" + separator + ")?";

function escapeRegex(text) {
    return text.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&");
}

function unique(values) {
    const distinct = new Set(values);
    return distinct.size === 1 ? distinct.values().next().value : null;
}

export function makeDetector(keywords, [pinMin, pinMax], [tokenMin, tokenMax]) {
    if (!keywords.length)
        return () => null;
    const terms = [...keywords].sort((a, b) => b.length - a.length).map(escapeRegex);
    const keyword = left + "(?:" + terms.join("|") + ")" + right;
    const pin = "[0-9]{" + pinMin + "," + pinMax + "}";
    const token = "(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{" + tokenMin + "," + tokenMax + "}";
    const candidate = left + "(?:" + pin + "|" + token + ")" + right;
    const hasKeyword = new RegExp(keyword, "iu");
    const linked = new RegExp(keyword + separator + connector + "[«“\"']?(" + candidate + ")", "giu");
    const anyCode = new RegExp(candidate, "gu");

    return text => {
        if (!text || !hasKeyword.test(text))
            return null;
        const nearKeywords = [...text.matchAll(linked)].map(match => match[1]);
        if (nearKeywords.length)
            return unique(nearKeywords);
        return unique([...text.matchAll(anyCode)].map(match => match[0]));
    };
}
