/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { AgentEvent } from './actionPlatformAgents.js';
import { IRoutine, IRoutineRun } from './actionPlatformRoutines.js';
import { StepStatus } from './actionPlatformSteps.js';
import { StepEffect } from './actionPlatformStepTools.js';
import { ITask, ITaskApp, LANE_STAGES, LaneStage, TaskState } from './actionPlatformTasks.js';

export const LIVE_BATCH_MAX_EVENTS = 500;
export const LIVE_BATCH_MAX_BYTES = 200_000;
export const LIVE_LINE_MAX = 2048;
export const LIVE_TASK_LOG_MAX = 5000;
export const LIVE_OUTBOX_MAX_BYTES = 50_000_000;
export const LIVE_PAUSE_MS = 10 * 60_000;
export const LIVE_TRUNCATED_LINE = '[log truncated]';

export type LiveEventType = 'task.created' | 'task.stage' | 'task.log' | 'task.links' | 'task.finished' | 'routine.upsert' | 'routine.run' | 'machine.heartbeat';

export type LiveStage = 'decide' | 'issue' | 'implement' | 'pull_request' | 'review';

export type LiveOutcome = 'done' | 'failed' | 'cancelled';

export interface ILiveApp {
	readonly name: string;
	readonly remote: string;
}

export interface ILiveLine {
	readonly at: string;
	readonly text: string;
}

export interface ILiveSource {
	readonly kind: 'manual' | 'routine';
	readonly routine_id?: string;
}

/**
 * A custom plan step as the web sees it, sent as the optional `step` field of a `task.stage` event.
 */
export interface ILiveStep {
	readonly step_id: string;
	readonly app_name: string;
	readonly title: string;
	readonly tool?: string;
	readonly effect: StepEffect;
	readonly status: StepStatus;
	readonly output?: string;
	readonly error?: string;
}

export type LiveValue = string | number | boolean | undefined | readonly string[] | readonly ILiveLine[] | ILiveSource | ILiveStep;

export interface ILiveDraft {
	readonly type: LiveEventType;
	readonly at: number;
	readonly app?: ILiveApp;
	readonly data: Readonly<Record<string, LiveValue>>;
}

export interface ILiveEvent {
	readonly seq: number;
	readonly type: LiveEventType;
	readonly at: string;
	readonly app?: ILiveApp;
	readonly data: Readonly<Record<string, LiveValue>>;
}

export interface ILiveMachine {
	readonly id: string;
	readonly name: string;
	readonly os: string;
	readonly studio_version: string;
}

export interface ILiveBatch {
	readonly machine: ILiveMachine;
	readonly events: readonly ILiveEvent[];
}

export interface ILiveTaskSnapshot {
	readonly stage: LiveStage;
	readonly stageStatus: 'started' | 'done' | 'failed';
	readonly issueUrl?: string;
	readonly pullRequestUrl?: string;
	readonly finished?: LiveOutcome;
	readonly steps?: Readonly<Record<string, ILiveStepSnapshot>>;
}

/**
 * What was last sent for one step of one lane: its payload signature and how many of its log lines.
 */
export interface ILiveStepSnapshot {
	readonly signature: string;
	readonly logCount: number;
}

export interface ILiveRoutineSnapshot {
	readonly signature: string;
	readonly lastRunAt: number;
}

export function liveStage(stage: LaneStage): LiveStage {
	switch (stage) {
		case LaneStage.Draft: return 'decide';
		case LaneStage.Issue: return 'issue';
		case LaneStage.Worktree:
		case LaneStage.Agent:
		case LaneStage.Tests:
		case LaneStage.Quality:
		case LaneStage.Commit: return 'implement';
		case LaneStage.Push:
		case LaneStage.PullRequest:
		case LaneStage.Ci: return 'pull_request';
		default: return 'review';
	}
}

function stageIndex(stage: LaneStage): number {
	if (stage === LaneStage.Draft) {
		return -1;
	}

	return stage === LaneStage.Merged ? LANE_STAGES.length : LANE_STAGES.indexOf(stage);
}

export function currentLiveStage(lanes: readonly ITaskApp[]): { readonly stage: LiveStage; readonly status: 'started' | 'done' | 'failed' } {
	if (!lanes.length) {
		return { stage: 'decide', status: 'started' };
	}

	if (lanes.some(lane => lane.status === 'failed')) {
		const failed = lanes.find(lane => lane.status === 'failed')!;

		return { stage: liveStage(failed.stage), status: 'failed' };
	}

	if (lanes.every(lane => lane.stage === LaneStage.Merged)) {
		return { stage: 'review', status: 'done' };
	}

	const active = lanes.filter(lane => lane.stage !== LaneStage.Merged).sort((left, right) => stageIndex(left.stage) - stageIndex(right.stage))[0];

	return { stage: liveStage(active.stage), status: 'started' };
}

export function liveOutcome(state: TaskState, previous: LiveOutcome | undefined): LiveOutcome | undefined {
	if (previous && !(previous === 'cancelled' && (state === TaskState.Running || state === TaskState.Waiting || state === TaskState.ReadyForReview))) {
		return previous;
	}

	switch (state) {
		case TaskState.Done: return 'done';
		case TaskState.Failed: return 'failed';
		case TaskState.Archived:
		case TaskState.Blocked: return 'cancelled';
		default: return undefined;
	}
}

const SECRET_PATTERNS: readonly RegExp[] = [
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	/\bgh[pousr]_[A-Za-z0-9]{20,}/g,
	/\bglpat-[A-Za-z0-9_-]{16,}/g,
	/\bsk-[A-Za-z0-9_-]{20,}/g,
	/\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
	/\bAKIA[0-9A-Z]{16}\b/g,
	/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
	/\b(?<key>password|passwd|secret|token|api[_-]?key)(?<sep>\s*[=:]\s*)\S+/gi,
	/(?<scheme>[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi,
];

export interface IRedactContext {
	readonly home?: string;
	readonly roots?: readonly string[];
}

function pathVariants(path: string): string[] {
	const trimmed = path.replace(/[\\/]+$/, '');

	return trimmed ? [trimmed, trimmed.replace(/\\/g, '/'), trimmed.replace(/\//g, '\\')] : [];
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redactLine(text: string, context: IRedactContext = {}): string {
	let result = text;

	for (const pattern of SECRET_PATTERNS) {
		result = result.replace(pattern, (...args: unknown[]) => {
			const groups = args[args.length - 1] as { key?: string; sep?: string; scheme?: string } | undefined;

			if (groups?.key) {
				return `${groups.key}${groups.sep}***`;
			}

			if (groups?.scheme) {
				return `${groups.scheme}***@`;
			}

			return '***';
		});
	}

	for (const root of context.roots ?? []) {
		for (const variant of pathVariants(root)) {
			result = result.replace(new RegExp(escapeRegExp(variant), 'gi'), '<app>');
		}
	}

	for (const variant of context.home ? pathVariants(context.home) : []) {
		result = result.replace(new RegExp(escapeRegExp(variant), 'gi'), '~');
	}

	return result.length > LIVE_LINE_MAX ? result.slice(0, LIVE_LINE_MAX) : result;
}

function firstLine(text: string, max: number): string {
	const line = text.split(/\r?\n/).map(part => part.trim()).find(Boolean) ?? '';

	return line.length > max ? `${line.slice(0, max)}...` : line;
}

function fileName(path: string): string {
	return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function agentLogLine(event: AgentEvent): string | undefined {
	switch (event.kind) {
		case 'message': return firstLine(event.text, 240) || undefined;
		case 'command': return `$ ${firstLine(event.command, 240)}${event.exitCode !== undefined && event.exitCode !== 0 ? ` (exit ${event.exitCode})` : ''}`;
		case 'fileEdit': return `edit ${fileName(event.path)}`;
		case 'toolCall': return `tool ${event.call.name}`;
		case 'result': return `${event.isError ? 'failed' : 'result'}: ${firstLine(event.text, 240)}`;
		case 'error': return `error: ${firstLine(event.message, 240)}`;
		default: return undefined;
	}
}

export class LiveLogBudget {

	private readonly used = new Map<string, number>();

	constructor(private readonly limit: number = LIVE_TASK_LOG_MAX) { }

	take(taskId: string, lines: readonly ILiveLine[]): ILiveLine[] {
		const used = this.used.get(taskId) ?? 0;

		if (used > this.limit) {
			return [];
		}

		const room = this.limit - used;
		const kept = lines.slice(0, room);

		if (lines.length > room) {
			this.used.set(taskId, this.limit + 1);

			return [...kept, { at: lines[room].at, text: LIVE_TRUNCATED_LINE }];
		}

		this.used.set(taskId, used + kept.length);

		return kept;
	}

	forget(taskId: string): void {
		this.used.delete(taskId);
	}
}

export function taskSource(task: Pick<ITask, 'createdBy'>): ILiveSource {
	const match = /^routine:(?<id>.+)$/.exec(task.createdBy);

	return match?.groups ? { kind: 'routine', routine_id: match.groups.id } : { kind: 'manual' };
}

function taskIssueUrl(task: ITask): string | undefined {
	return task.issue?.url ?? task.apps.find(lane => lane.issue)?.issue?.url;
}

function taskPullRequestUrl(task: ITask): string | undefined {
	return task.apps.find(lane => lane.pullRequest)?.pullRequest?.url;
}

export function taskEvents(previous: ILiveTaskSnapshot | undefined, task: ITask, app: ILiveApp | undefined, now: number, context: IRedactContext = {}): { readonly events: ILiveDraft[]; readonly snapshot: ILiveTaskSnapshot | undefined } {
	if (!app || (!previous && (task.state === TaskState.Draft || task.state === TaskState.Archived))) {
		return { events: [], snapshot: previous };
	}

	const events: ILiveDraft[] = [];
	const current = currentLiveStage(task.apps);
	const issueUrl = taskIssueUrl(task);
	const pullRequestUrl = taskPullRequestUrl(task);
	const outcome = liveOutcome(task.state, previous?.finished);

	if (!previous) {
		events.push({ type: 'task.created', at: now, app, data: { task_id: task.id, title: redactLine(task.title, context), source: taskSource(task), app_names: task.apps.map(lane => lane.appName) } });
	}

	const reopened = !!previous?.finished && !outcome;

	if (!previous || reopened || previous.stage !== current.stage || previous.stageStatus !== current.status) {
		events.push({ type: 'task.stage', at: now, app, data: { task_id: task.id, stage: current.stage, status: current.status } });
	}

	if ((issueUrl && issueUrl !== previous?.issueUrl) || (pullRequestUrl && pullRequestUrl !== previous?.pullRequestUrl)) {
		events.push({ type: 'task.links', at: now, app, data: { task_id: task.id, issue_url: issueUrl, pull_request_url: pullRequestUrl } });
	}

	if (outcome && outcome !== previous?.finished) {
		events.push({ type: 'task.finished', at: now, app, data: { task_id: task.id, outcome, summary: redactLine(task.title, context) } });
	}

	const snapshot: ILiveTaskSnapshot = { stage: current.stage, stageStatus: current.status, issueUrl, pullRequestUrl, finished: outcome };

	if (!task.plan) {
		return { events, snapshot };
	}

	const steps = stepEvents(previous?.steps, task, app, current, now, context);

	return { events: [...events, ...steps.events], snapshot: { ...snapshot, steps: steps.snapshot } };
}

function stepEvents(previous: Readonly<Record<string, ILiveStepSnapshot>> | undefined, task: ITask, app: ILiveApp, current: { readonly stage: LiveStage; readonly status: 'started' | 'done' | 'failed' }, now: number, context: IRedactContext): { readonly events: ILiveDraft[]; readonly snapshot: Record<string, ILiveStepSnapshot> } {
	const events: ILiveDraft[] = [];
	const snapshot: Record<string, ILiveStepSnapshot> = {};
	const at = new Date(now).toISOString();

	for (const lane of task.apps) {
		for (const step of task.plan ?? []) {
			if (step.kind !== 'custom') {
				continue;
			}

			const state = lane.stepStates?.[step.id];
			const key = `${lane.appId}/${step.id}`;
			const payload: ILiveStep = {
				step_id: step.id,
				app_name: lane.appName,
				title: redactLine(step.title, context),
				tool: step.tool,
				effect: step.effect,
				status: state?.status ?? 'pending',
				output: state?.output === undefined ? undefined : redactLine(state.output, context),
				error: state?.error === undefined ? undefined : redactLine(state.error, context),
			};
			const signature = JSON.stringify(payload);
			const log = state?.log ?? [];
			const before = previous?.[key];
			const sent = before && before.logCount <= log.length ? before.logCount : 0;

			if (before?.signature !== signature) {
				events.push({ type: 'task.stage', at: now, app, data: { task_id: task.id, stage: current.stage, status: current.status, step: payload } });
			}

			if (log.length > sent) {
				events.push({ type: 'task.log', at: now, app, data: { task_id: task.id, step_id: step.id, lines: log.slice(sent).map(text => ({ at, text: redactLine(text, context) })) } });
			}

			snapshot[key] = { signature, logCount: log.length };
		}
	}

	return { events, snapshot };
}

export function logDraft(taskId: string, app: ILiveApp, lines: readonly ILiveLine[], now: number, stepId?: string): ILiveDraft {
	return { type: 'task.log', at: now, app, data: stepId === undefined ? { task_id: taskId, lines } : { task_id: taskId, step_id: stepId, lines } };
}

export type LiveRoutineState = 'active' | 'paused' | 'archived';

export function routineState(routine: Pick<IRoutine, 'active' | 'archived'>): LiveRoutineState {
	return routine.archived ? 'archived' : routine.active ? 'active' : 'paused';
}

export function routineSignature(routine: IRoutine, appNames: readonly string[], scheduleLabel: string): string {
	return JSON.stringify([routine.name, routine.cron, scheduleLabel, routineState(routine), routine.autonomy, appNames, routine.skills.map(skill => skill.name), routine.nextRunAt ?? 0]);
}

function runStatus(run: IRoutineRun): 'started' | 'finished' | 'skipped' {
	switch (run.outcome) {
		case 'queued': return 'started';
		case 'skipped': return 'skipped';
		default: return 'finished';
	}
}

export function routineEvents(previous: ILiveRoutineSnapshot | undefined, routine: IRoutine, appNames: readonly string[], app: ILiveApp | undefined, scheduleLabel: string, now: number, context: IRedactContext = {}): { readonly events: ILiveDraft[]; readonly snapshot: ILiveRoutineSnapshot } {
	const lastRunAt = routine.runs.reduce((max, run) => Math.max(max, run.at), 0);
	const signature = routineSignature(routine, appNames, scheduleLabel);

	if (!app) {
		return { events: [], snapshot: { signature, lastRunAt } };
	}

	const events: ILiveDraft[] = [];

	if (previous?.signature !== signature) {
		events.push({
			type: 'routine.upsert',
			at: now,
			app,
			data: {
				routine_id: routine.id,
				name: redactLine(routine.name, context),
				schedule_label: scheduleLabel,
				cron: routine.cron,
				state: routineState(routine),
				autonomy: routine.autonomy,
				app_names: appNames,
				skill_names: routine.skills.map(skill => skill.name),
				next_run_at: routine.nextRunAt === undefined ? undefined : new Date(routine.nextRunAt).toISOString(),
			},
		});
	}

	for (const run of routine.runs.filter(candidate => candidate.at > (previous?.lastRunAt ?? lastRunAt)).sort((left, right) => left.at - right.at)) {
		events.push({
			type: 'routine.run',
			at: run.at,
			app,
			data: {
				routine_id: routine.id,
				run_id: `${routine.id}@${run.at}`,
				status: runStatus(run),
				task_ids: run.taskIds,
				reason: run.outcome === 'queued' ? undefined : redactLine(run.detail, context),
			},
		});
	}

	return { events, snapshot: { signature, lastRunAt } };
}

export function heartbeatDraft(runningTasks: number, activeRoutines: number, now: number): ILiveDraft {
	return { type: 'machine.heartbeat', at: now, data: { running_tasks: runningTasks, active_routines: activeRoutines } };
}

export function toEvent(draft: ILiveDraft, seq: number): ILiveEvent {
	return { seq, type: draft.type, at: new Date(draft.at).toISOString(), app: draft.app, data: draft.data };
}

export function eventBytes(event: ILiveEvent): number {
	return VSBuffer.fromString(JSON.stringify(event)).byteLength;
}

export function splitBatches(events: readonly ILiveEvent[], maxEvents: number = LIVE_BATCH_MAX_EVENTS, maxBytes: number = LIVE_BATCH_MAX_BYTES): ILiveEvent[][] {
	const batches: ILiveEvent[][] = [];
	let current: ILiveEvent[] = [];
	let size = 0;

	for (const event of events) {
		const bytes = eventBytes(event);

		if (current.length && (current.length >= maxEvents || size + bytes > maxBytes)) {
			batches.push(current);
			current = [];
			size = 0;
		}

		current.push(event);
		size += bytes;
	}

	if (current.length) {
		batches.push(current);
	}

	return batches;
}

const PROTECTED_EVENTS: ReadonlySet<LiveEventType> = new Set(['task.created', 'task.finished', 'routine.upsert']);

export function trimOutbox(events: readonly ILiveEvent[], maxBytes: number = LIVE_OUTBOX_MAX_BYTES): { readonly events: ILiveEvent[]; readonly droppedLogTasks: string[] } {
	const kept = [...events];
	const droppedLogTasks = new Set<string>();
	let total = kept.reduce((sum, event) => sum + eventBytes(event), 0);

	const drop = (matches: (event: ILiveEvent) => boolean): boolean => {
		const index = kept.findIndex(matches);

		if (index < 0) {
			return false;
		}

		const [removed] = kept.splice(index, 1);

		total -= eventBytes(removed);

		if (removed.type === 'task.log') {
			droppedLogTasks.add(String(removed.data.task_id));
		}

		return true;
	};

	while (total > maxBytes && (drop(event => event.type === 'task.log') || drop(event => !PROTECTED_EVENTS.has(event.type)))) {
		continue;
	}

	return { events: kept, droppedLogTasks: [...droppedLogTasks] };
}

export function backoffMs(attempt: number, random: number): number {
	const base = Math.min(300_000, 2_000 * Math.pow(2, Math.max(0, attempt)));

	return Math.round(base * (0.5 + 0.5 * Math.min(1, Math.max(0, random))));
}

export interface ILiveRejection {
	readonly seq: number;
	readonly reason: string;
}

export type LivePushResult =
	| { readonly kind: 'ok'; readonly accepted: number; readonly duplicates: number; readonly rejected: readonly ILiveRejection[]; readonly lastSeq: number | undefined }
	| { readonly kind: 'rateLimited'; readonly afterMs: number }
	| { readonly kind: 'noScope' }
	| { readonly kind: 'tooBig' }
	| { readonly kind: 'failed'; readonly message: string };

interface ILivePushBody {
	readonly accepted?: number;
	readonly duplicates?: number;
	readonly rejected?: readonly ILiveRejection[];
	readonly last_seq?: number;
	readonly retry_after?: number;
}

function parseBody(output: string): ILivePushBody | undefined {
	const start = output.indexOf('{');
	const end = output.lastIndexOf('}');

	if (start < 0 || end <= start) {
		return undefined;
	}

	try {
		return JSON.parse(output.slice(start, end + 1)) as ILivePushBody;
	} catch {
		return undefined;
	}
}

export function interpretPushResponse(body: { readonly accepted?: number; readonly duplicates?: number; readonly rejected?: readonly ILiveRejection[]; readonly last_seq?: number } | undefined): LivePushResult {
	return { kind: 'ok', accepted: body?.accepted ?? 0, duplicates: body?.duplicates ?? 0, rejected: body?.rejected ?? [], lastSeq: body?.last_seq };
}

export function interpretPushStatus(status: number, message: string): LivePushResult {
	switch (status) {
		case 403: return { kind: 'noScope' };
		case 413: return { kind: 'tooBig' };
		case 429: return { kind: 'rateLimited', afterMs: 30_000 };
		default: return { kind: 'failed', message: firstLine(message, 200) || `HTTP ${status}` };
	}
}

export function interpretPush(code: number, output: string): LivePushResult {
	const body = parseBody(output);

	switch (code) {
		case 0: return { kind: 'ok', accepted: body?.accepted ?? 0, duplicates: body?.duplicates ?? 0, rejected: body?.rejected ?? [], lastSeq: body?.last_seq };
		case 3: return { kind: 'noScope' };
		case 4: return { kind: 'tooBig' };
		case 5: return { kind: 'rateLimited', afterMs: Math.max(1, body?.retry_after ?? 30) * 1000 };
		default: return { kind: 'failed', message: firstLine(output, 200) || `exit ${code}` };
	}
}

export class LiveProjectPauses {

	private readonly until = new Map<string, number>();

	pause(appName: string, now: number): void {
		this.until.set(appName, now + LIVE_PAUSE_MS);
	}

	isPaused(appName: string, now: number): boolean {
		const until = this.until.get(appName);

		if (until === undefined) {
			return false;
		}

		if (until <= now) {
			this.until.delete(appName);

			return false;
		}

		return true;
	}
}

export function pausesAfter(rejections: readonly ILiveRejection[], events: readonly ILiveEvent[]): string[] {
	const bySeq = new Map(events.map(event => [event.seq, event] as const));
	const names = new Set<string>();

	for (const rejection of rejections) {
		const app = bySeq.get(rejection.seq)?.app;

		if (app && (rejection.reason === 'sharing_off' || rejection.reason === 'project_not_found')) {
			names.add(app.name);
		}
	}

	return [...names];
}
