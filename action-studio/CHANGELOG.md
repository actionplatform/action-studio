# Changelog

All notable changes to Action Studio. Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow the VS Code base plus an `action.N` suffix.

## [Unreleased]

### Added
- Initiatives: group tasks, order lanes with dependencies (`after` a stage of another lane), progress per initiative, briefing section for agents.
- Local mode: use the IDE without a hosted platform. Folders become apps, notes live in `.action-platform/context`, issues, pull requests and CI go through `gh` and `git`. CI is skipped when a repository has no workflows.
- Pinned `action-platform` CLI: private virtual environment install, compatibility range check, PATH fallback, status bar entry and commands.
- Safe JSON writes for tasks and initiatives (temporary file, rename, `.bak`, parse fallback).
- Project site with privacy policy and code signing policy.
- Thin, theme-colored scrollbars on Windows.

### Fixed
- Lanes no longer rerun the whole pipeline when a pull request is already merged: the engine reads the real PR state before each stage and on CI polls.
- A watchdog hands stalled stages to the self-heal agent; `NEEDS_USER:` blocks a lane with a reason.
- Agents no longer add AI attribution lines to commits, pull request titles or bodies; the engine strips them as a safety net.
- The self-heal agent can read platform state (`current_context`, `list_apps`, CI tools) and run `git ls-remote`.
- New tasks default to the pull request pipeline when auto deploy is off.

## [1.150.0-action.6]
- Windows `.cmd` and `.bat` tools run through `cmd.exe` (no more `spawn EINVAL`).
- Release workflow for six targets.
