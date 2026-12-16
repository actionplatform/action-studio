/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildDigest, laneNoticeKind } from '../../common/actionPlatformDigest.js';
import { draftLane, ITask, ITaskApp, LaneStage, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';

suite('ActionPlatform digest', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const hour = 3_600_000;
	const now = 100 * hour;

	const lane = (patch: Partial<ITaskApp>): ITaskApp => ({ ...draftLane({ appId: 'api', appName: 'api' }, 'claude'), ...patch });

	const task = (id: string, state: TaskState, updatedAt: number, apps: ITaskApp[]): ITask => ({ id, schemaVersion: TASK_SCHEMA_VERSION, title: `Title ${id}`, description: 'd', organizationId: 'o', projectId: 'p', apps, state, createdAt: 1, updatedAt, createdBy: 'me', defaultsSnapshot: {}, archived: false });

	test('a lane is worth a notice only at a gate, a block, a failure or the end', () => {
		assert.deepStrictEqual((['waiting', 'blocked', 'failed', 'done', 'running', 'queued', 'idle', 'stopped'] as const).map(status => laneNoticeKind({ status })).concat(laneNoticeKind({ status: 'blocked', dependencyWait: true })), ['gate', 'blocked', 'failed', 'done', undefined, undefined, undefined, undefined, undefined]);
	});

	test('the digest lists finished work, what needs the developer and the token usage of the window', () => {
		const usage = { inputTokens: 1000, outputTokens: 200 };
		const digest = buildDigest([
			task('T-1', TaskState.Done, now - hour, [lane({ stage: LaneStage.Merged, status: 'done', usage })]),
			task('T-2', TaskState.Done, now - 48 * hour, [lane({ stage: LaneStage.Merged, status: 'done', usage })]),
			task('T-3', TaskState.Waiting, now - 2 * hour, [lane({ stage: LaneStage.Merge, status: 'waiting', blockedReason: 'Waiting for your approval before merge', usage })]),
			task('T-4', TaskState.Running, now - hour, [lane({ status: 'running' })]),
		], now);

		assert.deepStrictEqual(digest.split('\n').filter(line => /^(- |## |Tasks active)/.test(line)), [
			'## Finished (1)',
			'- T-1 Title T-1 (api)',
			'## Needs you (1)',
			'- T-3 Title T-3: api waiting, Waiting for your approval before merge',
			'## Running (1)',
			'## Usage',
			'Tasks active in the window used 2000 input and 400 output tokens.',
		]);
	});
});
