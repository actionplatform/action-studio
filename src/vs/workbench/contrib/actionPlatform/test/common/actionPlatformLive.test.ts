/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { agentLogLine, backoffMs, currentLiveStage, eventBytes, heartbeatDraft, ILiveApp, ILiveEvent, interpretPush, interpretPushResponse, interpretPushStatus, LIVE_TRUNCATED_LINE, LiveLogBudget, LiveProjectPauses, liveStage, pausesAfter, redactLine, routineEvents, splitBatches, taskEvents, taskSource, toEvent, trimOutbox } from '../../common/actionPlatformLive.js';
import { IRoutine } from '../../common/actionPlatformRoutines.js';
import { ITask, ITaskApp, LaneStage, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';

suite('ActionPlatform live', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const app: ILiveApp = { name: 'storefront', remote: 'https://github.com/acme/storefront.git' };

	const lane = (stage: LaneStage, status: ITaskApp['status'] = 'running', extra: Partial<ITaskApp> = {}): ITaskApp => ({ appId: 'a', appName: 'storefront', provider: 'claude', stage, status, attempt: 0, ...extra });

	const task = (apps: ITaskApp[], state: TaskState, extra: Partial<ITask> = {}): ITask => ({ id: 'T-1', schemaVersion: TASK_SCHEMA_VERSION, title: 'Fix test', description: 'd', organizationId: 'o', projectId: 'p', apps, state, createdAt: 1, updatedAt: 1, createdBy: 'user', defaultsSnapshot: {}, archived: false, ...extra });

	const routine = (extra: Partial<IRoutine> = {}): IRoutine => ({ id: 'R-1', name: 'Nightly', prompt: 'secret prompt', cron: '0 2 * * *', appKeys: ['o/p/a'], skills: [{ kind: 'named', name: 'git-flow' }, { kind: 'inline', name: 'mine', description: 'x', body: 'secret body' }], autonomy: 'full', powers: { issues: true, fix: true, pullRequest: true, ship: false }, maxTasks: 3, skipIfActive: true, active: true, nextRunAt: Date.UTC(2026, 11, 17, 2, 0, 0), runs: [], createdAt: 1, updatedAt: 1, archived: false, ...extra });

	test('engine stages map to the five stages of the contract', () => {
		assert.deepStrictEqual(
			[LaneStage.Draft, LaneStage.Issue, LaneStage.Worktree, LaneStage.Agent, LaneStage.Tests, LaneStage.Commit, LaneStage.Push, LaneStage.PullRequest, LaneStage.Ci, LaneStage.AutoReview, LaneStage.Review, LaneStage.DeployProd].map(liveStage),
			['decide', 'issue', 'implement', 'implement', 'implement', 'implement', 'pull_request', 'pull_request', 'pull_request', 'review', 'review', 'review']
		);
	});

	test('the least advanced lane sets the stage and a failed lane wins', () => {
		assert.deepStrictEqual([
			currentLiveStage([lane(LaneStage.Agent), lane(LaneStage.PullRequest)]),
			currentLiveStage([lane(LaneStage.Merged, 'done'), lane(LaneStage.Tests)]),
			currentLiveStage([lane(LaneStage.Agent), lane(LaneStage.Tests, 'failed')]),
			currentLiveStage([lane(LaneStage.Merged, 'done')]),
			currentLiveStage([]),
		], [
			{ stage: 'implement', status: 'started' },
			{ stage: 'implement', status: 'started' },
			{ stage: 'implement', status: 'failed' },
			{ stage: 'review', status: 'done' },
			{ stage: 'decide', status: 'started' },
		]);
	});

	test('a draft task sends nothing and a running one is created with its stage', () => {
		assert.deepStrictEqual(taskEvents(undefined, task([lane(LaneStage.Draft, 'idle')], TaskState.Draft), app, 10).events, []);

		const created = taskEvents(undefined, task([lane(LaneStage.Agent)], TaskState.Running, { createdBy: 'routine:R-3' }), app, 10);

		assert.deepStrictEqual(created.events.map(event => [event.type, event.data]), [
			['task.created', { task_id: 'T-1', title: 'Fix test', source: { kind: 'routine', routine_id: 'R-3' }, app_names: ['storefront'] }],
			['task.stage', { task_id: 'T-1', stage: 'implement', status: 'started' }],
		]);
	});

	test('only what changed is sent on the next snapshot', () => {
		const first = taskEvents(undefined, task([lane(LaneStage.Agent)], TaskState.Running), app, 10);
		const same = taskEvents(first.snapshot, task([lane(LaneStage.Agent)], TaskState.Running), app, 11);
		const moved = taskEvents(first.snapshot, task([lane(LaneStage.PullRequest, 'running', { pullRequest: { number: 7, url: 'https://github.com/acme/storefront/pull/7', draft: true } })], TaskState.Running, { issue: { number: 4, url: 'https://github.com/acme/storefront/issues/4' } }), app, 12);

		assert.deepStrictEqual(same.events, []);
		assert.deepStrictEqual(moved.events.map(event => [event.type, event.data]), [
			['task.stage', { task_id: 'T-1', stage: 'pull_request', status: 'started' }],
			['task.links', { task_id: 'T-1', issue_url: 'https://github.com/acme/storefront/issues/4', pull_request_url: 'https://github.com/acme/storefront/pull/7' }],
		]);
	});

	test('a task finishes once with its outcome', () => {
		const running = taskEvents(undefined, task([lane(LaneStage.Agent)], TaskState.Running), app, 10);
		const done = taskEvents(running.snapshot, task([lane(LaneStage.Merged, 'done')], TaskState.Done), app, 20);
		const again = taskEvents(done.snapshot, task([lane(LaneStage.Merged, 'done')], TaskState.Done), app, 30);
		const failed = taskEvents(running.snapshot, task([lane(LaneStage.Tests, 'failed')], TaskState.Failed), app, 20);
		const cancelled = taskEvents(running.snapshot, task([lane(LaneStage.Agent)], TaskState.Archived, { archived: true }), app, 20);

		assert.deepStrictEqual([
			done.events.map(event => event.type),
			done.events.find(event => event.type === 'task.finished')?.data.outcome,
			again.events,
			failed.events.find(event => event.type === 'task.finished')?.data.outcome,
			cancelled.events.find(event => event.type === 'task.finished')?.data.outcome,
		], [['task.stage', 'task.finished'], 'done', [], 'failed', 'cancelled']);
	});

	test('a blocked task is cancelled and reopens when it runs again', () => {
		const running = taskEvents(undefined, task([lane(LaneStage.Agent)], TaskState.Running), app, 10);
		const blocked = taskEvents(running.snapshot, task([lane(LaneStage.Agent)], TaskState.Blocked), app, 20);
		const resumed = taskEvents(blocked.snapshot, task([lane(LaneStage.Agent)], TaskState.Running), app, 30);

		assert.deepStrictEqual([
			blocked.events.map(event => event.type),
			blocked.events.find(event => event.type === 'task.finished')?.data.outcome,
			resumed.events.map(event => event.type),
		], [['task.finished'], 'cancelled', ['task.stage']]);
	});

	test('a task without a plan keeps its snapshot without steps', () => {
		const sent = taskEvents(undefined, task([lane(LaneStage.Agent)], TaskState.Running), app, 10);

		assert.deepStrictEqual(sent.snapshot, { stage: 'implement', stageStatus: 'started', issueUrl: undefined, pullRequestUrl: undefined, finished: undefined });
	});

	test('custom plan steps are sent on change with their logs tagged by step', () => {
		const plan: ITask['plan'] = [
			{ id: 'S-0', kind: 'builtin', stage: LaneStage.Agent, title: 'Agent', effect: 'local' },
			{ id: 'S-1', kind: 'custom', title: 'Check token=abc123', tool: 'shell', effect: 'read' },
		];
		const withState = (stepStates: ITaskApp['stepStates']) => task([lane(LaneStage.Agent, 'running', { stepStates })], TaskState.Running, { plan });
		const first = taskEvents(undefined, withState(undefined), app, 10);
		const running = taskEvents(first.snapshot, withState({ 'S-1': { status: 'running', log: ['ran ghp_abcdefghijklmnopqrstuvwxyz0123456789'] } }), app, 11);
		const same = taskEvents(running.snapshot, withState({ 'S-1': { status: 'running', log: ['ran ghp_abcdefghijklmnopqrstuvwxyz0123456789'] } }), app, 12);
		const done = taskEvents(same.snapshot, withState({ 'S-1': { status: 'done', output: 'y'.repeat(5000), log: ['ran ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'ok'] } }), app, 13);
		const step = (status: string, output?: string) => ({ task_id: 'T-1', stage: 'implement', status: 'started', step: { step_id: 'S-1', app_name: 'storefront', title: 'Check token=***', tool: 'shell', effect: 'read', status, output, error: undefined } });

		assert.deepStrictEqual([
			first.events.map(event => [event.type, event.data]),
			running.events.map(event => [event.type, event.data]),
			same.events,
			done.events.map(event => [event.type, event.data]),
		], [
			[['task.created', { task_id: 'T-1', title: 'Fix test', source: { kind: 'manual' }, app_names: ['storefront'] }], ['task.stage', { task_id: 'T-1', stage: 'implement', status: 'started' }], ['task.stage', step('pending')]],
			[['task.stage', step('running')], ['task.log', { task_id: 'T-1', step_id: 'S-1', lines: [{ at: new Date(11).toISOString(), text: 'ran ***' }] }]],
			[],
			[['task.stage', step('done', 'y'.repeat(2048))], ['task.log', { task_id: 'T-1', step_id: 'S-1', lines: [{ at: new Date(13).toISOString(), text: 'ok' }] }]],
		]);
	});

	test('a task with no resolvable app sends nothing', () => {
		assert.deepStrictEqual(taskEvents(undefined, task([lane(LaneStage.Agent)], TaskState.Running), undefined, 10), { events: [], snapshot: undefined });
	});

	test('the source tells routines from manual tasks', () => {
		assert.deepStrictEqual([taskSource({ createdBy: 'routine:R-9' }), taskSource({ createdBy: 'user' })], [{ kind: 'routine', routine_id: 'R-9' }, { kind: 'manual' }]);
	});

	test('a routine sends its description but never its prompt or skill bodies', () => {
		const sent = routineEvents(undefined, routine(), ['storefront'], app, 'Every day 02:00', 100);

		assert.deepStrictEqual(sent.events.map(event => [event.type, event.data]), [
			['routine.upsert', { routine_id: 'R-1', name: 'Nightly', schedule_label: 'Every day 02:00', cron: '0 2 * * *', state: 'active', autonomy: 'full', app_names: ['storefront'], skill_names: ['git-flow', 'mine'], next_run_at: '2026-12-17T02:00:00.000Z' }],
		]);
		assert.strictEqual(JSON.stringify(sent.events).includes('secret'), false);
	});

	test('a routine is sent again only when it changes, and each new run is sent once', () => {
		const first = routineEvents(undefined, routine(), ['storefront'], app, 'Every day 02:00', 100);
		const same = routineEvents(first.snapshot, routine(), ['storefront'], app, 'Every day 02:00', 101);
		const paused = routineEvents(first.snapshot, routine({ active: false }), ['storefront'], app, 'Every day 02:00', 102);
		const ran = routineEvents(first.snapshot, routine({ runs: [{ at: 150, outcome: 'queued', taskIds: ['T-4'], detail: '1 task(s) started.' }, { at: 160, outcome: 'skipped', taskIds: [], detail: 'Previous run is still active.' }] }), ['storefront'], app, 'Every day 02:00', 170);

		assert.deepStrictEqual([
			same.events,
			paused.events.map(event => event.data.state),
			ran.events.map(event => [event.type, event.data.status, event.data.run_id, event.data.reason]),
		], [
			[],
			['paused'],
			[['routine.run', 'started', 'R-1@150', undefined], ['routine.run', 'skipped', 'R-1@160', 'Previous run is still active.']],
		]);
	});

	test('runs that already existed when Studio started are not replayed', () => {
		const existing = routine({ runs: [{ at: 50, outcome: 'queued', taskIds: ['T-1'], detail: 'x' }] });
		const first = routineEvents(undefined, existing, ['storefront'], app, 'Every day 02:00', 100);

		assert.deepStrictEqual(first.events.map(event => event.type), ['routine.upsert']);
	});

	test('agent events become short log lines and noise is dropped', () => {
		assert.deepStrictEqual([
			agentLogLine({ kind: 'message', text: '\n  Looking at the cart total\nsecond line' }),
			agentLogLine({ kind: 'command', command: 'pnpm test checkout', exitCode: 1 }),
			agentLogLine({ kind: 'command', command: 'ls', exitCode: 0 }),
			agentLogLine({ kind: 'fileEdit', path: '/Users/ana/work/storefront/src/cart/total.ts' }),
			agentLogLine({ kind: 'fileEdit', path: 'C:\\work\\storefront\\src\\cart\\total.ts' }),
			agentLogLine({ kind: 'error', message: 'boom' }),
			agentLogLine({ kind: 'raw', text: 'x' }),
			agentLogLine({ kind: 'session', sessionId: 's' }),
		], ['Looking at the cart total', '$ pnpm test checkout (exit 1)', '$ ls', 'edit total.ts', 'edit total.ts', 'error: boom', undefined, undefined]);
	});

	test('secrets, credentials in urls and local folders are redacted', () => {
		const context = { home: '/Users/ana', roots: ['/Users/ana/work/storefront', 'C:\\work\\storefront'] };

		assert.deepStrictEqual([
			redactLine('push with ghp_abcdefghijklmnopqrstuvwxyz0123456789', context),
			redactLine('Authorization: Bearer abcdefgh12345678', context),
			redactLine('export API_KEY=hunter2 and password: swordfish', context),
			redactLine('clone https://ana:pw123@github.com/acme/x.git', context),
			redactLine('sk-abcdefghijklmnopqrstuvwxyz and AKIAABCDEFGHIJKLMNOP', context),
			redactLine('-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY----- done', context),
			redactLine('edit /Users/ana/work/storefront/src/a.ts and /Users/ana/.zshrc', context),
			redactLine('open C:\\work\\storefront\\src\\a.ts', context),
			redactLine('plain line', context),
		], [
			'push with ***',
			'Authorization: ***',
			'export API_KEY=*** and password: ***',
			'clone https://***@github.com/acme/x.git',
			'*** and ***',
			'*** done',
			'edit <app>/src/a.ts and ~/.zshrc',
			'open <app>\\src\\a.ts',
			'plain line',
		]);
	});

	test('a log line is cut at two kilobytes', () => {
		assert.strictEqual(redactLine('x'.repeat(5000)).length, 2048);
	});

	test('a task keeps at most the log budget and then one truncation line', () => {
		const budget = new LiveLogBudget(3);
		const line = (n: number) => ({ at: `t${n}`, text: `l${n}` });

		assert.deepStrictEqual([
			budget.take('T-1', [line(1), line(2)]),
			budget.take('T-1', [line(3), line(4), line(5)]),
			budget.take('T-1', [line(6)]),
			budget.take('T-2', [line(1)]),
		], [
			[line(1), line(2)],
			[line(3), { at: 't4', text: LIVE_TRUNCATED_LINE }],
			[],
			[line(1)],
		]);
	});

	test('events are split by count and by size and keep their order', () => {
		const event = (seq: number, text = 'x'): ILiveEvent => toEvent({ type: 'task.log', at: 0, app, data: { task_id: 'T-1', lines: [{ at: 'a', text }] } }, seq);
		const events = [1, 2, 3, 4, 5].map(seq => event(seq));

		assert.deepStrictEqual(splitBatches(events, 2).map(batch => batch.map(item => item.seq)), [[1, 2], [3, 4], [5]]);
		assert.deepStrictEqual(splitBatches([event(1, 'a'.repeat(100)), event(2, 'b'.repeat(100)), event(3)], 500, eventBytes(event(1, 'a'.repeat(100))) + eventBytes(event(2, 'b'.repeat(100)))).map(batch => batch.map(item => item.seq)), [[1, 2], [3]]);
		assert.deepStrictEqual(splitBatches([], 2), []);
	});

	test('a full outbox drops log lines first and never the protected events', () => {
		const log = (seq: number, task: string): ILiveEvent => toEvent({ type: 'task.log', at: 0, app, data: { task_id: task, lines: [{ at: 'a', text: 'x'.repeat(100) }] } }, seq);
		const created = (seq: number): ILiveEvent => toEvent({ type: 'task.created', at: 0, app, data: { task_id: 'T-1', title: 't', source: { kind: 'manual' }, app_names: ['a'] } }, seq);
		const stage = (seq: number): ILiveEvent => toEvent({ type: 'task.stage', at: 0, app, data: { task_id: 'T-1', stage: 'implement', status: 'started' } }, seq);
		const trimmed = trimOutbox([created(1), log(2, 'T-1'), stage(3), log(4, 'T-2'), log(5, 'T-2')], eventBytes(created(1)) + eventBytes(stage(3)) + eventBytes(log(5, 'T-2')));

		assert.deepStrictEqual([trimmed.events.map(event => event.seq), trimmed.droppedLogTasks.sort()], [[1, 3, 5], ['T-1', 'T-2']]);
		assert.deepStrictEqual(trimOutbox([created(1)], 10).events.map(event => event.seq), [1]);
	});

	test('retry waits grow, cap at five minutes and carry jitter', () => {
		assert.deepStrictEqual([backoffMs(0, 1), backoffMs(1, 1), backoffMs(3, 1), backoffMs(20, 1), backoffMs(20, 0), backoffMs(0, 5)], [2000, 4000, 16000, 300000, 150000, 2000]);
	});

	test('the answer of a push is read from the exit code and the body', () => {
		assert.deepStrictEqual([
			interpretPush(0, '{"accepted":3,"duplicates":1,"rejected":[{"seq":9,"reason":"sharing_off"}],"last_seq":12}'),
			interpretPush(0, ''),
			interpretPush(3, ''),
			interpretPush(4, ''),
			interpretPush(5, 'noise {"retry_after":12} tail'),
			interpretPush(5, ''),
			interpretPush(1, 'first line\nsecond'),
			interpretPush(1, ''),
		], [
			{ kind: 'ok', accepted: 3, duplicates: 1, rejected: [{ seq: 9, reason: 'sharing_off' }], lastSeq: 12 },
			{ kind: 'ok', accepted: 0, duplicates: 0, rejected: [], lastSeq: undefined },
			{ kind: 'noScope' },
			{ kind: 'tooBig' },
			{ kind: 'rateLimited', afterMs: 12000 },
			{ kind: 'rateLimited', afterMs: 30000 },
			{ kind: 'failed', message: 'first line' },
			{ kind: 'failed', message: 'exit 1' },
		]);
	});

	test('a project that refuses is paused for ten minutes and others are not', () => {
		const pauses = new LiveProjectPauses();
		const events = [toEvent(heartbeatDraft(0, 0, 0), 1), toEvent({ type: 'task.stage', at: 0, app, data: {} }, 2), toEvent({ type: 'task.stage', at: 0, app: { name: 'api', remote: 'r' }, data: {} }, 3)];
		const names = pausesAfter([{ seq: 2, reason: 'sharing_off' }, { seq: 3, reason: 'invalid' }, { seq: 1, reason: 'sharing_off' }], events);

		for (const name of names) {
			pauses.pause(name, 1000);
		}

		assert.deepStrictEqual([names, pauses.isPaused('storefront', 1000 + 599_999), pauses.isPaused('storefront', 1000 + 600_000), pauses.isPaused('api', 1000)], [['storefront'], true, false, false]);
	});

	test('the heartbeat counts what runs', () => {
		assert.deepStrictEqual(heartbeatDraft(2, 3, 5), { type: 'machine.heartbeat', at: 5, data: { running_tasks: 2, active_routines: 3 } });
	});

	test('push answers map to results', () => {
		assert.deepStrictEqual(
			[interpretPushResponse({ accepted: 2, duplicates: 1, rejected: [{ seq: 3, reason: 'sharing_off' }], last_seq: 9 }), interpretPushResponse(undefined)],
			[{ kind: 'ok', accepted: 2, duplicates: 1, rejected: [{ seq: 3, reason: 'sharing_off' }], lastSeq: 9 }, { kind: 'ok', accepted: 0, duplicates: 0, rejected: [], lastSeq: undefined }]
		);
		assert.deepStrictEqual(
			[interpretPushStatus(403, ''), interpretPushStatus(413, ''), interpretPushStatus(429, ''), interpretPushStatus(500, 'boom\nmore'), interpretPushStatus(502, '')],
			[{ kind: 'noScope' }, { kind: 'tooBig' }, { kind: 'rateLimited', afterMs: 30000 }, { kind: 'failed', message: 'boom' }, { kind: 'failed', message: 'HTTP 502' }]
		);
	});
});
