# Skill management

## Features

Open **Skills** below **Plugins** in the Harness sidebar to search Built-in, Self-authored and Third-party skills, preview Markdown, and open source repositories. Code blocks support copying and wrapping.

## Installation

Enter `@dawn0608/dsh-skill-manager` in **Plugins → Add plugin**, or run:

```bash
dsh plugin --profile <profile> add @dawn0608/dsh-skill-manager
```

Restart Harness if prompted. Fully quit Desktop before changing its profile through the CLI.

## Usage and configuration

- Search by name or description and open a skill to preview it. The list uses Harness's native global catalog and source precedence.
- Skills shipped with Harness are built-in: skills in its official packages, such as `dsh-doc`, mounted by preset compositions through `customSkillDirs`, and skills registered at runtime by Host plugins, such as the CUA provider's `computer-use`.
- Shared skill provenance comes from `<agentsHome>/skills/.provenance.json`. Set `agentsHome` in **Plugins → Skill management** (or `cordis.patch.yml`), or fall back to `$DSH_AGENTS_HOME` (default `~/.agents`; supports absolute paths and `~/`). Keys are relative paths such as `my-skill/SKILL.md`; `origin` is `self` or `third-party`. An optional credential-free HTTPS `repository` supplies the source link. Unconfirmed origins appear under Third-party.
- The list refreshes on opening and returning to the foreground, with a 15-second foreground poll.

## Requirements and limitations

- Requires Harness `>=0.3.0-rc.1 <0.4.0` and Node.js 24 or later. No other AI tools or background service are required.
- Read-only: skill loading and invocation follow Harness's native rules and skill frontmatter. The plugin does not modify skills or application configurations.

## Development

Run `npm test -w @dawn0608/dsh-skill-manager` from the repository root, or `npm run verify` for all plugins. Tests use isolated files and native Harness services.
