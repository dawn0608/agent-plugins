# Desktop notifications

Native desktop notifications for DeepSeek Harness, aligned with Antigravity CLI and Claude Code in trigger events, message style, and notification sound. Click any alert to jump straight back to that session.

## Features

- Fixed backend trigger policy aligned across all three tools: completed replies (non-empty), user questions, plan approvals, and turn errors or limits.
- Uses the same notification sound resolution chain (`DESKTOP_NOTIFY_SOUND`, or `/Applications/ChatGPT.app/Contents/Resources/codex-notification.wav` on macOS, falling back to the OS default sound) without double-beeping.
- Automatically suppresses subagent sessions, user-cancelled turns, empty replies, and ordinary tool-permission prompts, and redacts API keys, bearer tokens, JWTs, and secret pairs before display.
- Clicking a notification focuses the application window and opens the corresponding session.
- Contributes minimal native-styled controls under **Settings → General → Notifications** reusing DeepSeek Harness control styles.

## Installation

> Fully quit DeepSeek Harness Desktop before modifying the `desktop` profile.

```bash
dsh plugin --profile desktop add @dawn0608/dsh-desktop-notify
```

Or add `@dawn0608/dsh-desktop-notify` from **Plugins → Add plugin** in DeepSeek Harness Desktop.

## Usage and configuration

Trigger categories are managed automatically on the Host. Open **Settings → General → Notifications** to configure:

- **Desktop notifications**: master switch (enabled by default), permission status badge, and **Send test** button.
- **Only in background or another session**: suppresses alerts while the window is focused on the same session (enabled by default).
- **Notification sound**: plays the matched shared sound (or OS default sound when unavailable; enabled by default). Set `soundPath` in **Plugins → Desktop notifications** (or `cordis.patch.yml`) or the `DESKTOP_NOTIFY_SOUND` environment variable to use a custom `.wav` / `.caf` / `.aiff` file.

Preferences are persisted locally in the client and take effect immediately without restarting.

## Requirements and limitations

- DeepSeek Harness `>=0.3.0-rc.1 <0.4.0` and Node.js `>=24`.
- Notifications are delivered through the DeepSeek Harness Desktop renderer or browser tab; headless CLI sessions without an attached UI do not emit desktop alerts.
- On macOS or Windows, ensure system notification permissions are enabled for DeepSeek Harness (or your browser when using the Web UI).

## Development

```bash
cd deepseek
npm ci
npm run verify
```
