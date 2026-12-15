# Smoke checklist

Run before each release on a clean profile. Mark each line.

## Start
- [ ] App opens, Action Platform view visible in the activity bar
- [ ] Welcome offers both a hosted login and Use Locally
- [ ] Status bar shows the CLI state (pinned, PATH fallback or off)

## Local mode
- [ ] Use Locally lists the open folder as an app in the Local organization
- [ ] Context notes save to `.action-platform/context/*.md`
- [ ] A repository without workflows skips CI instead of waiting

## Tasks
- [ ] New Task creates a task and its lanes
- [ ] A lane runs agent, tests, commit, push, pull request, CI, merge
- [ ] A merged pull request moves the lane to Merged without rerunning stages
- [ ] Commit and PR text contain no AI attribution line
- [ ] A stalled stage is analyzed and either heals or blocks with a reason

## Initiatives
- [ ] Create an initiative and add tasks
- [ ] A lane with `after` waits for its dependency and starts when it is met
- [ ] Progress counts update

## Platform
- [ ] Remote login works against a self-hosted server
- [ ] Skills, rules and MCP check passes in quick setup

## Windows
- [ ] Installer runs, app starts, `npm` based test command works
