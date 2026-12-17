# Live: plan steps (additive contract)

Tasks with a dynamic plan now send their custom steps to Live. Nothing new is required from the web: every change is an optional field on an event type that already exists. Tasks without a plan send exactly what they sent before.

## No new event types

Studio sends no new event type. Step information travels on `task.stage` and `task.log`, so a server that does not know about steps keeps working.

## `task.stage` with an optional `step`

When a custom step (kind `custom`) appears or changes, Studio sends a `task.stage` event. `stage` and `status` hold the task's current values, the same as the last plain `task.stage`. A server that ignores `step` sees a repeated stage, which changes nothing.

```json
{
  "type": "task.stage",
  "data": {
    "task_id": "T-1",
    "stage": "implement",
    "status": "started",
    "step": {
      "step_id": "S-1",
      "app_name": "storefront",
      "title": "Check the changelog",
      "tool": "shell",
      "effect": "read",
      "status": "running",
      "output": "optional, set once the step has output",
      "error": "optional, set when the step failed"
    }
  }
}
```

- `status` is one of `pending`, `waiting`, `running`, `done`, `failed`, `refused`.
- `effect` is one of `read`, `local`, `externalReversible`, `externalIrreversible`.
- `tool` may be missing.
- A step is identified by `task_id`, `app_name` and `step_id`. A task over several apps sends one step per app.
- The event is sent only when one of these fields changes. The latest event for a step replaces the earlier ones.
- Built-in steps are not sent; they are already covered by the five stages.

## `task.log` with an optional `step_id`

Log lines written by a step arrive as a normal `task.log` event with an extra `step_id`. Lines without `step_id` belong to the task as before. Group by `step_id` to show the log of each step.

```json
{ "type": "task.log", "data": { "task_id": "T-1", "step_id": "S-1", "lines": [{ "at": "2026-12-17T10:00:00.000Z", "text": "ran the check" }] } }
```

Step lines share the task's log budget (5000 lines, then one `[log truncated]` line) and follow the Live logs setting.

## Redaction and limits

Titles, outputs, errors and log lines go through the same redaction as other Live text: secrets, credentials in URLs and local folders are masked. Each of these strings is cut at 2048 characters.
