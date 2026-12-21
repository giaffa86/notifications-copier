# Notifications Copier

<p align="center">
  <img src="assets/logo.svg" alt="Notifications Copier logo" width="160">
</p>

GNOME Shell extension that copies verification codes, OTPs, PINs, and short authentication tokens from notifications to the clipboard. It can also paste a code into the active text field.

Targets GNOME Shell 50.

## How It Works

The extension watches GNOME Shell notifications through MessageTray. When a notification contains a configured keyword such as `code`, `token`, `otp`, or `pin`, it searches the notification text for:

- a numeric code within the configured digit range, or
- a token within the configured length range that contains both letters and digits.

The detector gives priority to a code that follows a configured keyword. It skips a notification when several distinct codes are equally likely. The selected code goes to the clipboard used by `Ctrl+C` and `Ctrl+V`.

## Settings and dictionaries

Open the extension’s preferences and choose a dictionary under **Keywords by language**. The editor displays one dictionary at a time. English, Italian, Spanish, French, German, Portuguese and Dutch have built-in dictionaries. The interface follows the session language and falls back to English.

Enter a tag such as `pl` and select **Add** to save and select the new dictionary. Separate keywords with commas. Keyword edits, enable switches and removals are saved automatically. Re-adding a removed tag restores its words and enabled setting. A custom keyword list from an earlier release is available under **Previous keywords** with detection limited to that list until you enable other dictionaries.

The minimum and maximum constrain each other for both PINs and tokens. Equal minimum and maximum values are allowed.

## Automatic paste and testing

Enable **Paste into the focused text field** in the extension’s preferences. The extension sends `Ctrl+V` when the same editable field is still focused and its application matches the active window. Password fields, unsupported applications and focus changes fall back to clipboard copy. Select a field after enabling the option so GNOME can observe its focus.

Select an enabled dictionary in **Keywords by language**, then choose a **Test keyword** under **Troubleshooting**. The first keyword in the dictionary is selected by default. **Send test notification** sends a sample within the configured PIN digit range through GNOME’s notification system. If automatic paste is enabled, focus a text field before the countdown ends. The sample uses the same filters, clipboard and paste path as other notifications.

## Start automatically at login

Enable Notifications Copier in the GNOME **Extensions** app. GNOME Shell loads enabled extensions when you sign in. The equivalent command is `gnome-extensions enable notifications-copier@giaffa86`.

## Security And Privacy

This extension is designed to stay local:

- It does not use the network.
- It does not send notification contents anywhere.
- It does not use telemetry.
- It does not spawn external commands.
- It does not keep a token history.
- It copies only to the normal clipboard, not the Linux `PRIMARY` selection clipboard.

There are still important security tradeoffs:

- The extension must read notification titles and bodies to detect codes.
- Any app that can read your clipboard may read a copied token.
- The last copied token is compared in memory for 90 seconds to avoid repeated copies.
- Automatic paste uses local accessibility events and checks the field's role and focus. When enabled, confirmation notifications display the copied code and say whether it was pasted.

The default behavior is conservative: a keyword must be present before a numeric code or token is copied. This reduces accidental copies from notifications containing unrelated numbers.

## Pros

- Fast OTP copy flow.
- No network access.
- No external dependencies.
- No background service outside GNOME Shell.
- Configurable keywords and code length ranges.
- Optional confirmation notification.

## Cons

- Clipboard contents are visible to local apps with clipboard access.
- Detection depends on notification text and keywords.
- False positives are possible if a notification contains a keyword and a matching number.
- GNOME Shell notification internals can change between Shell versions, so compatibility is declared only for tested versions.

## Settings

- `auto-copy`: master toggle.
- `auto-paste`: paste into a verified editable field. Disabled by default.
- `keyword-dictionaries`: case-insensitive keyword dictionaries.
- `pin-min-digits` / `pin-max-digits`: numeric PIN digit range.
- `token-min-length` / `token-max-length`: alphanumeric fallback range.
- `show-confirmation`: show the copied code in a GNOME notification.

## Development

Run the detector, settings and simulated focus tests with `node --experimental-default-type=module --test "tests/*.test.mjs"`.

Install and reload locally:

```bash
./scripts/sync-extension.sh
```

Send a test notification:

```bash
gdbus call --session \
  --dest org.freedesktop.Notifications \
  --object-path /org/freedesktop/Notifications \
  --method org.freedesktop.Notifications.Notify \
  "Test" 0 "" "Verification Code" "Your code: 123456" "[]" "{}" 5000
```

## Packaging

Build a validated local ZIP with `./scripts/package.sh`.

To install the ZIP on a GNOME desktop, run:

```sh
gnome-extensions install dist/notifications-copier@giaffa86.shell-extension.zip
gnome-extensions enable notifications-copier@giaffa86
```

For an update, add `--force` to the install command, then sign out and back in so GNOME Shell loads the new code.

## Languages and local packaging

English is the source language and fallback. Identifiers, user data, detection
keywords and external command output are kept as entered.

The JavaScript runs directly in GNOME Shell. Building the translation catalogues
requires gettext (`xgettext`, `msgmerge`, `msgcmp`, `msgfmt`) and Python 3; local
packaging also requires `zip` and `glib-compile-schemas`.

```sh
./scripts/i18n.sh update   # after changing translatable source strings
./scripts/i18n.sh compile  # compile it/es/de/fr/pt/nl catalogues
./scripts/i18n.sh check    # source coverage, completeness, format and compiled data
./scripts/package.sh      # validate and build dist/<uuid>.shell-extension.zip
```

`po/` holds the editable catalogues and template. The package and sync scripts
compile them and copy only the files in `scripts/runtime-files.txt`, including
`locale/<language>/LC_MESSAGES/<gettext-domain>.mo`. Source catalogues, tests,
development scripts, documentation and `gschemas.compiled` stay out of the ZIP.
Packaging does not install or reload the host extension. The sync script does.

Language verification: [docs/LOCALIZATION.md](docs/LOCALIZATION.md).
