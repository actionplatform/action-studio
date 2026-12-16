/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAppIssue } from '../../common/actionPlatformAppIssues.js';
import { ITask, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';
import { scheduleDue, scheduledAuditTitle, triggerAutonomy, triggerIssues, triggerPreset } from '../../common/actionPlatformTriggers.js';

suite('ActionPlatform triggers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const issue = (number: number, labels: string[], state: 'open' | 'closed' = 'open'): IAppIssue => ({ number, title: `Issue ${number}`, url: `https://github.com/o/r/issues/${number}`, labels, updatedAt: '', body: '', state });

	const taskFor = (url: string): ITask => ({ id: 'T-1', schemaVersion: TASK_SCHEMA_VERSION, title: 't', description: 'd', organizationId: 'o', projectId: 'p', apps: [], state: TaskState.Done, createdAt: 1, updatedAt: 1, createdBy: 'me', defaultsSnapshot: {}, archived: true, issue: { number: 1, url } });

	test('only open labeled issues without a task of any state are triggered', () => {
		const issues = [issue(1, ['Auto']), issue(2, ['auto', 'bug']), issue(3, ['bug']), issue(4, ['auto'], 'closed')];

		assert.deepStrictEqual([
			triggerIssues(issues, 'auto', [taskFor('https://github.com/O/R/issues/1')]).map(entry => entry.number),
			triggerIssues(issues, ' ', []).length,
		], [[2], 0]);
	});

	test('triggers never run fully autonomous and fall back to the agent plan', () => {
		assert.deepStrictEqual([triggerAutonomy('full'), triggerAutonomy('ask'), triggerAutonomy(undefined), triggerPreset('audit'), triggerPreset('nope')], ['safe', 'ask', 'safe', 'audit', 'auto']);
	});

	test('the schedule is due after its interval and never when off', () => {
		const hour = 3_600_000;

		assert.deepStrictEqual([scheduleDue(undefined, 5, 24), scheduleDue(0, 23 * hour, 24), scheduleDue(0, 24 * hour, 24), scheduleDue(undefined, 5, 0), scheduledAuditTitle(Date.UTC(2026, 11, 15), 'Stackin')], [true, false, true, false, 'Scheduled audit 2026-12-15: Stackin']);
	});
});
