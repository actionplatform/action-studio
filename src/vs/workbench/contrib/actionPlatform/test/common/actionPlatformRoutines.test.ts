/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITask, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';
import { cliErrorMessage, findHubItem, hubItemsFromApi, cronFromSpec, effectivePowers, groupAppChoices, routineSearchMatches, specFromCron, buildRoutineDescription, cronPresetId, routineMatchesFilter, routineStatus, DEFAULT_POWERS, IRoutine, isRoutineDue, nextCronRun, nextRoutineId, normalizeRoutine, parseCron, parseHubSearch, routinePipelinePreset, routineProblems, validateRoutine } from '../../common/actionPlatformRoutines.js';

suite('ActionPlatform routines', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('cron accepts lists, ranges and steps and rejects the rest', () => {
		assert.deepStrictEqual(
			['0 2 * * *', '*/15 9-17 * * 1-5', '0,30 * * * *', '61 * * * *', '* * *', '0 25 * * *', '*/0 * * * *'].map(value => !!parseCron(value)),
			[true, true, true, false, false, false, false]
		);
	});

	test('next run is the first matching minute after now', () => {
		const from = new Date(2026, 11, 16, 10, 20, 30).getTime();

		assert.deepStrictEqual([
			nextCronRun('0 * * * *', from) === new Date(2026, 11, 16, 11, 0, 0).getTime(),
			nextCronRun('0 2 * * *', from) === new Date(2026, 11, 17, 2, 0, 0).getTime(),
			nextCronRun('*/30 * * * *', from) === new Date(2026, 11, 16, 10, 30, 0).getTime(),
			nextCronRun('0 9 * * 1', from) === new Date(2026, 11, 21, 9, 0, 0).getTime(),
			nextCronRun('nope', from),
		], [true, true, true, true, undefined]);
	});

	test('a routine is due only when active, not archived and its time passed', () => {
		assert.deepStrictEqual([
			isRoutineDue({ active: true, archived: false, nextRunAt: 10 }, 10),
			isRoutineDue({ active: false, archived: false, nextRunAt: 10 }, 10),
			isRoutineDue({ active: true, archived: true, nextRunAt: 10 }, 10),
			isRoutineDue({ active: true, archived: false, nextRunAt: 11 }, 10),
			isRoutineDue({ active: true, archived: false }, 10),
		], [true, false, false, false, false]);
	});

	test('ids continue after the highest one', () => {
		assert.deepStrictEqual([nextRoutineId([]), nextRoutineId(['R-2', 'R-10', 'x'])], ['R-1', 'R-11']);
	});

	test('the pipeline follows what the routine may do', () => {
		assert.deepStrictEqual([
			routinePipelinePreset({ ...DEFAULT_POWERS, ship: true }, 'full'),
			routinePipelinePreset({ ...DEFAULT_POWERS, ship: true }, 'safe'),
			routinePipelinePreset({ issues: true, fix: true, pullRequest: false, ship: false }, 'safe'),
			routinePipelinePreset({ issues: true, fix: false, pullRequest: false, ship: false }, 'safe'),
		], ['full', 'pullRequest', 'agentOnly', 'audit']);
	});

	test('the description carries the prompt, named skills, inline skills and the permissions', () => {
		const text = buildRoutineDescription({
			prompt: 'Audit the app.',
			skills: [{ kind: 'named', name: 'repo-audit' }, { kind: 'inline', name: 'triage', description: 'Keep noise low', body: 'Fix only what a test proves.' }],
			powers: { issues: true, fix: false, pullRequest: false, ship: true },
			autonomy: 'safe',
		});

		assert.deepStrictEqual([
			text.startsWith('Audit the app.'),
			text.includes('`repo-audit`'),
			text.includes('## Skill: triage') && text.includes('Use it when: Keep noise low') && text.includes('Fix only what a test proves.'),
			text.includes('create issues') && !text.includes('merge and release') && !text.includes('open pull requests'),
		], [true, true, true, true]);
	});

	test('validation names the first problem', () => {
		const base = { name: 'n', prompt: 'p', cron: '0 2 * * *', appKeys: ['a'], skills: [] };

		assert.deepStrictEqual([
			validateRoutine(base),
			validateRoutine({ ...base, name: ' ' }),
			validateRoutine({ ...base, prompt: '' }),
			validateRoutine({ ...base, prompt: '', skills: [{ kind: 'named', name: 'repo-audit' }] }),
			validateRoutine({ ...base, cron: 'x' }),
			validateRoutine({ ...base, appKeys: [] }),
			validateRoutine({ ...base, skills: [{ kind: 'inline', name: 'a b', description: '', body: 'x' }] }),
			validateRoutine({ ...base, skills: [{ kind: 'inline', name: 'ok', description: '', body: ' ' }] }),
		], [undefined, 'name', 'prompt', undefined, 'cron', 'apps', 'skill', 'skill']);
	});

	test('validation lists every invalid field', () => {
		assert.deepStrictEqual([
			routineProblems({ name: 'n', prompt: 'p', cron: '0 2 * * *', appKeys: ['a'], skills: [] }),
			routineProblems({ name: ' ', prompt: '', cron: 'x', appKeys: [], skills: [] }),
			routineProblems({ name: 'n', prompt: '', cron: '0 2 * * *', appKeys: ['a'], skills: [{ kind: 'inline', name: 'ok', description: '', body: ' ' }] }),
		], [[], ['name', 'prompt', 'cron', 'apps'], ['skill']]);
	});

	test('normalizing fills defaults and keeps only the latest runs', () => {
		const runs = Array.from({ length: 25 }, (_, index) => ({ at: index, outcome: 'queued' as const, taskIds: [], detail: '' }));
		const routine: IRoutine = normalizeRoutine({ id: 'R-1', name: 'n', runs, maxTasks: 0 });

		assert.deepStrictEqual([routine.runs.length, routine.runs[0].at, routine.maxTasks, routine.active, routine.autonomy, routine.powers], [20, 5, 1, false, 'safe', DEFAULT_POWERS]);
	});

	test('hub search output is read from a boxed table', () => {
		const output = [
			'┏━━━━━━━━━━┳━━━━━━━━┳━━━━━━━━━━━━━━━━━━━━┓',
			'┃ slug     ┃ latest ┃ description        ┃',
			'┡━━━━━━━━━━╇━━━━━━━━╇━━━━━━━━━━━━━━━━━━━━┩',
			'│ repo-audit │ 1.4.0 │ Deep audit for bugs │',
			'│ git-flow   │ 0.2.1 │ Branch rules        │',
			'└──────────┴────────┴────────────────────┘',
		].join('\n');

		assert.deepStrictEqual(parseHubSearch(output), [
			{ slug: 'repo-audit', version: '1.4.0', description: 'Deep audit for bugs' },
			{ slug: 'git-flow', version: '0.2.1', description: 'Branch rules' },
		]);
		assert.deepStrictEqual(parseHubSearch(''), []);
	});

	test('cli error message skips table borders and keeps wrapped errors', () => {
		assert.strictEqual(cliErrorMessage('error: 400: this token spans every organization: send X-Organization: <id or \nslug>\n'), 'error: 400: this token spans every organization: send X-Organization: <id or slug>');
		assert.strictEqual(cliErrorMessage('boom\n\u2514\u2500\u2500\u2500\u2500\u2518\n'), 'boom');
	});

	const laneTask = (status: 'running' | 'waiting' | 'done', archived = false): ITask => ({ id: 'T-1', schemaVersion: TASK_SCHEMA_VERSION, title: 't', description: 'd', organizationId: 'o', projectId: 'p', apps: [{ appId: 'a', appName: 'A', stage: 'agent', status, provider: 'claude' } as unknown as ITask['apps'][number]], state: TaskState.Running, createdAt: 1, updatedAt: 1, createdBy: 'routine:R-1', defaultsSnapshot: {}, archived });

	test('status comes from the latest task of the routine', () => {
		assert.deepStrictEqual([
			routineStatus({ id: 'R-1', active: false }, [laneTask('running')]),
			routineStatus({ id: 'R-1', active: true }, [laneTask('running')]),
			routineStatus({ id: 'R-1', active: true }, [laneTask('waiting')]),
			routineStatus({ id: 'R-1', active: true }, [laneTask('done')]),
			routineStatus({ id: 'R-1', active: true }, [laneTask('running', true)]),
			routineStatus({ id: 'R-2', active: true }, [laneTask('running')]),
		], ['paused', 'running', 'needs', 'active', 'active', 'active']);
		assert.deepStrictEqual([routineMatchesFilter('needs', 'all'), routineMatchesFilter('needs', 'needs'), routineMatchesFilter('active', 'paused')], [true, true, false]);
	});

	test('a schedule that equals a preset is named by it', () => {
		assert.deepStrictEqual([cronPresetId('0 2 * * *'), cronPresetId(' 0 * * * * '), cronPresetId('*/5 * * * *')], ['daily', 'hourly', undefined]);
	});

	test('a cron expression maps to a visual schedule and back', () => {
		const cases = ['15 * * * *', '0 2 * * *', '30 9 * * 1-5', '0 8 * * 1', '*/5 * * * *', '0 2 1 * *', 'bad'];

		assert.deepStrictEqual(cases.map(cron => specFromCron(cron).frequency), ['hourly', 'daily', 'weekdays', 'weekly', 'custom', 'custom', 'custom']);
		assert.deepStrictEqual(cases.slice(0, 4).map(cron => cronFromSpec(specFromCron(cron))), cases.slice(0, 4));
		assert.deepStrictEqual([specFromCron('30 9 * * 1-5').hour, specFromCron('30 9 * * 1-5').minute, specFromCron('0 8 * * 0').weekday, cronFromSpec(specFromCron('*/5 * * * *'))], [9, 30, 0, '*/5 * * * *']);
	});

	test('shipping is dropped unless the autonomy is full', () => {
		const powers = { issues: true, fix: true, pullRequest: true, ship: true };

		assert.deepStrictEqual([effectivePowers(powers, 'safe').ship, effectivePowers(powers, 'ask').ship, effectivePowers(powers, 'full').ship, effectivePowers(powers, 'safe').issues], [false, false, true, true]);
	});

	test('routine search ignores case and blank queries', () => {
		assert.deepStrictEqual([routineSearchMatches({ name: 'CI failure triage' }, 'ci F'), routineSearchMatches({ name: 'Weekly' }, ' '), routineSearchMatches({ name: 'Weekly' }, 'x')], [true, true, false]);
	});

	test('app choices are grouped by project and filtered by app or project', () => {
		const choices = [{ key: 'w/b', project: 'web', app: 'next' }, { key: 'a/j', project: 'automation', app: 'job' }, { key: 'w/a', project: 'web', app: 'api' }];

		assert.deepStrictEqual(groupAppChoices(choices, '').map(group => [group.project, group.apps.map(app => app.app)]), [['automation', ['job']], ['web', ['api', 'next']]]);
		assert.deepStrictEqual(groupAppChoices(choices, 'WEB / n').length, 0);
		assert.deepStrictEqual(groupAppChoices(choices, 'job').map(group => group.project), ['automation']);
		assert.deepStrictEqual(groupAppChoices(choices, 'web', 2).map(group => group.apps.length), [2]);
	});

	test('hub items from the API keep skills and their latest version', () => {
		assert.deepStrictEqual(
			hubItemsFromApi({ items: [{ id: 'a', slug: 'sentry-watch', kind: 'skill', description: 'Watch', latest: '1.2.0' }, { id: 'b', slug: 'tool', kind: 'plugin' }, { id: 'c', slug: 'no-version', kind: 'skill', latest: null }] }),
			[{ id: 'a', slug: 'sentry-watch', description: 'Watch', version: '1.2.0' }, { id: 'c', slug: 'no-version', description: '', version: '' }]
		);
		assert.deepStrictEqual(hubItemsFromApi(undefined), []);
	});

	test('hub item lookup prefers the unscoped skill with that slug', () => {
		assert.strictEqual(findHubItem([{ id: 'p', slug: 's', kind: 'skill', project_id: 'x' }, { id: 'o', slug: 's', kind: 'skill' }, { id: 'z', slug: 's', kind: 'plugin' }], 's')?.id, 'o');
		assert.strictEqual(findHubItem([{ id: 'p', slug: 's', kind: 'skill', project_id: 'x' }], 's')?.id, 'p');
		assert.strictEqual(findHubItem([], 's'), undefined);
	});
});
