# Desktop Notify

Native desktop notifications for DeepSeek Harness. Receive system alerts when a turn finishes, fails, hits a limit, or pauses for your approval, question, or plan review, and click any alert to jump straight back to that session.

## Features

- Event-driven notifications with zero idle polling, using the native Web `Notification` API and DeepSeek Harness Desktop's signed bundle and icon.
- Covers reply completion (with redacted summary), tool approvals (auto-dismissed once decided), user questions, plan reviews, and turn errors or limits.
- Filters out background subagent sessions and user-cancelled turns automatically, and redacts API keys, bearer tokens, JWTs, and secret pairs before display.
- Clicking a notification focuses the application window and opens the corresponding session.
- Contributes native controls under **Settings → General → Notifications** for master toggle, background-only Do Not Disturb, sound, per-event switches, and a one-click test button.

## Installation

> Fully quit DeepSeek Harness Desktop before modifying the `desktop` profile.

```bash
dsh plugin --profile desktop add @dawn0608/dsh-desktop-notify
```

Or add `@dawn0608/dsh-desktop-notify` from **Plugins → Add plugin** in DeepSeek Harness Desktop.

## Usage and configuration

Once installed and enabled, open **Settings → General → Notifications** to configure:

- **Enable desktop notifications**: master switch (enabled by default).
- **Only when in background or another session**: suppresses alerts while the window is focused on the same session (enabled by default).
- **Play notification sound**: plays the OS default notification sound (enabled by default).
- **Event toggles**: independently toggle reply completion, approvals/questions/plan reviews, and errors/limits.
- **Send test**: verifies system notification permission and sends an immediate test alert.

Preferences are persisted locally in the client and take effect immediately without restarting.

## Requirements and limitations

- DeepSeek Harness `>=0.2.2-rc.1 <0.4.0` and Node.js `>=24`.
- Notifications are delivered through the DeepSeek Harness Desktop renderer or browser tab; headless CLI sessions without an attached UI do not emit desktop alerts.
- On macOS or Windows, ensure system notification permissions are enabled for DeepSeek Harness (or your browser when using the Web UI).

## Development

```bash
cd deepseek
npm ci
npm run verify
```
