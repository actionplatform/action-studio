# Changelog

All notable changes to Action Studio. Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow the VS Code base plus an `action.N` suffix.

## [Unreleased]

## [1.150.0-action.34]

### Added

- `actionPlatform.events.stream` refreshes pipelines, pull requests and the App page from the platform event stream, with polling as the fallback (#15)
- The README lists what Studio does when the platform lacks a feature (#15)

## [1.150.0-action.33]

### Fixed

- Text-only buttons such as Send to Agent, Allow Once, Deny and Retry no longer collapse in narrow task panels

## [1.150.0-action.32]

### Fixed

- Hub install downloads the skill zip as binary and verifies its sha256

## [1.150.0-action.31]

### Changed

- Hub search, hub install and Live push call the API with the Studio session; the CLI is needed only for agent MCP

## [1.150.0-action.30]

### Fixed

- Windows: CLI install and version probe use UTF-8 and a single PATH (#105)

## [1.150.0-action.29]

### Fixed

- The unreachable-server error now shows the underlying reason (#103)

## [1.150.0-action.28]

### Fixed
- The cron expression in the routine editor is always editable; typing in it switches the schedule to Custom cron (#101).

## [1.150.0-action.27]

### Fixed
- The pinned Action Platform CLI install no longer gives up when neither uv nor Python is installed: it tries uv, every usable Python (skipping the Windows Store stub), pipx, then downloads a checksum-verified standalone uv that brings its own Python. If the pinned version cannot be installed it falls back to older versions from product.json, then to the latest published release when it supports Hub and Live, and reports which features are off or that an untested version runs. Every failure reason is shown in the CLI status (#98).

## [1.150.0-action.26]

### Fixed
- The pinned Action Platform CLI is now 0.101.0 (was 0.87.1), so Hub search and Live work on machines that use the pinned install.

## [1.150.0-action.25]

### Added
- Live sends the steps of a task plan to the web app: status, effect, output and a log per step, as optional fields on existing events. Tasks without a plan send exactly what they sent before.

## [1.150.0-action.24]

### Changed
- Steps are open-ended: the planner turns every action a routine asks for into a step run by the agent with its own tools (including email), gated only by autonomy. The engine no longer sends email itself.

### Added
- Routine editor: Send email permission, Auto/Fixed plan mode, email recipients and an inline fixed-steps editor with a plan hint.
- Task details show the planned steps with effect badges, per-step status, log and output; routine runs list the plan each task used.

### Added
- Dynamic task steps: the planner proposes steps for a task from a closed tool catalog (read, shell, email, webhook), each with an effect (read, local, external reversible, external irreversible) checked against the routine permissions and autonomy.
- Routines accept `planMode` (fixed or auto), fixed steps that always run, email recipients and a Send email permission. New routines default to auto.
- Each step keeps its own status, output and log; steps needing approval pause the lane.

## [1.150.0-action.23]

### Fixed
- Routines no longer open a tracking issue (label `action-studio`) when Create issues is off, and audit findings are not turned into issues either.

## [1.150.0-action.22]

### Changed
- Live is on by default and no longer asks for confirmation; turn it off with the setting `actionPlatform.live.enabled`.

### Fixed
- Stopped (blocked) tasks no longer show as running on the web; they publish as cancelled and reopen when they run again.

## [1.150.0-action.21]

### Fixed
- The Run Now icon is visible on primary buttons, the Routines and Tasks pages use the full editor width, Workspaces app names get more room and hide secondary columns earlier, and the task applications table no longer draws the app name over its facts.

## [1.150.0-action.20]

### Fixed
- The Hub tab in the routine form shows the real CLI error instead of a table border, and keeps the results when the table parsed.

## [1.150.0-action.19]

### Changed
- Workspaces page: one grouped, expandable table with a shared column grid, search, filters and keyboard navigation; the Organizations sidebar lists projects and focuses them in the page.
- Tasks sidebar: two-line rows with the routine name and run time, status icons and a full-title tooltip.
- Task details: compact header, collapsible instructions, one result summary, an applications table, and an always-horizontal pipeline that groups stages when the editor is narrow.
- Task Output: compact toolbar, aligned timestamps with type icons, rendered Markdown, code and diffs, grouped repeated events, search highlighting and scroll that never jumps while reading.
- Routines: sidebar counts and states, a metrics strip, a run timeline, a two-column form with an app multiselect and an inline Skills section.

## [1.150.0-action.18]

### Added
- Live publisher: tasks and routines publish their state and logs to the platform in batches through `action-platform live push`, with a status bar item, redaction of secrets, an outbox with backoff and the settings `actionPlatform.live.enabled`, `actionPlatform.live.machineName` and `actionPlatform.live.logs`.
- Routine runs are paginated, show their outcome and task chips, and the Setup card shows app names instead of keys.

### Fixed
- Maximize Logs no longer blanks the task detail when it is docked in the Task Output view.

## [1.150.0-action.17]

### Fixed
- The Routines editor no longer leaves large gaps between fields, the title no longer overlaps its subtitle, sidebar rows keep their action button on the same line and every button, input and select uses the Action Platform font (Geist, Inter) with Geist Mono for code and a 11, 12 and 13 px type scale.

## [1.150.0-action.16]

### Changed
- Routines redesign: searchable routine list with row actions (open, run now, edit, pause or resume, duplicate, delete), a two-column editor with a pinned footer, a searchable multi-select app picker, skills added on demand, a compact schedule with the time zone, an expandable cron expression and the next run, an autonomy segmented control, permissions that follow the autonomy level, and a layout that follows the editor width.

## [1.150.0-action.15]

### Added
- Routines: a Routines sidebar and page to register a cron schedule with a prompt. Each run creates a task that decides, implements, opens issues and fixes problems on its own, within the autonomy level and permissions you set. Runs only while Action Studio is open.
- Skills per routine: pick from your library, search and install from the hub, choose an installed skill, type a name, or write one in place and edit a copy of an installed one.

## [1.150.0-action.14]

### Fixed
- The macOS Apple silicon build runs on `macos-latest` again; the `macos-14` runner configuration is not supported for this repository.

## [1.150.0-action.13]

### Fixed
- A lane no longer blocks at the CI stage when the platform returns a transient error while polling: the poll keeps going for up to ten consecutive errors instead of asking the agent to fix it.
- Agents can run the GitHub CLI (`gh`), so reviews and CI diagnosis can read the pull request.
- The macOS Apple silicon build is published with the other targets in action.14.

## [1.150.0-action.12]

### Changed
- Faster startup: the Node.js compile cache is generated in the release builds, and the built-in Copilot Chat extension is no longer bundled, which saves about 40 MB and its startup activation.
- The Tasks view coalesces task changes into one refresh every 100 ms instead of one per event.

## [1.150.0-action.11]

### Fixed
- The window opens again. action.10 registered a second `actionPlatform.tasks.stopAll` command, which aborted the workbench startup and left the window blank.

## [1.150.0-action.10]

### Added
- Autonomy levels (`actionPlatform.tasks.autonomy`: ask, safe, full) that decide which stages wait for approval, a task time budget and stuck detection that blocks a lane after the same failure three times.
- Audit pipeline: the agent reads without changing files, the report is posted on the issue, one issue is opened per finding in the affected repository and the audit issue is closed. The pipeline cards gain Audit and Let the agent choose, where the agent plans the pipeline from a closed catalog.
- Triggers: open issues with a configured label and scheduled audits create tasks without a click (`actionPlatform.triggers.*`, off by default, never fully autonomous).
- An audit is done only with a report and a valid findings line; optional auto-save of the context notes an agent proposes (`actionPlatform.tasks.autoSaveContext`).
- Notifications when a lane waits for approval, is blocked or failed, or finishes, with Approve and Retry actions, and a Show Task Digest command.

### Fixed
- A task that ends without code changes posts the agent's report on the issue and closes it, instead of leaving it open without a result.
- The branch is rebased onto the base before the first push; conflicts go to the agent, which resolves the markers while the engine continues the rebase.
- Agent runs can run `pytest`, `python -m pytest` and `poetry run pytest` without a permission prompt.

## [1.150.0-action.9]

### Added
- Tasks are translated to English before the issues are created; the initiative name is optional and derived from the task.

### Fixed
- Agents use the MCP server of the signed-in organization's profile instead of the default one; the profile is re-detected when the organization changes.
- Agent runs can invoke skills and read more platform data (deployments, releases, templates, teams, logs) without a permission prompt.
- The task list, initiatives and issues show only the selected organization.
- A task over several apps creates one issue per app, in each app's own repository.
- Agent runs no longer fail with "Invalid MCP configuration" when the Action Platform CLI is unavailable.

## [1.150.0-action.8]

### Added
- Windows installer (Inno Setup) next to the zip, per user, with an optional PATH entry.
- Quick setup check for the platform plugin (skills and rules) with a one-click install; Claude runs load it with `--plugin-dir`.
- Codex, Gemini and Copilot runs get a skills index in the briefing; Codex launches the pinned CLI.
- Tests and Quality run in parallel with one combined self-heal prompt.

### Fixed
- Release build: the initiative slug regex no longer breaks the one-byte startup bundle check.
- Task cost counts Claude's cumulative total once per process.
- The pinned CLI install picks the right Python interpreter on Windows.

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
