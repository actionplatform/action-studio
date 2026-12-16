/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { taskFacts, taskResultSummary } from '../../common/actionPlatformTaskDetailSummary.js';
import { draftLane, ITaskApp, LaneStage, LaneStatus } from '../../common/actionPlatformTasks.js';

function lane(stage: LaneStage, status: LaneStatus, extra: Partial<ITaskApp> = {}): ITaskApp {
	return { ...draftLane({ appId: stage, appName: stage }, 'claude'), stage, status, ...extra };
}

suite('ActionPlatform task detail summary', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('picks one result by precedence', () => {
		assert.deepStrictEqual([
			[lane(LaneStage.Merged, 'done'), lane(LaneStage.Merged, 'done')],
			[lane(LaneStage.Merged, 'done'), lane(LaneStage.Review, 'done')],
			[lane(LaneStage.Merged, 'done'), lane(LaneStage.Ci, 'failed')],
			[lane(LaneStage.Agent, 'running'), lane(LaneStage.Review, 'waiting')],
			[],
		].map(apps => taskResultSummary({ apps })), [
			{ kind: 'merged', count: 2, total: 2 },
			{ kind: 'review', count: 1, total: 2 },
			{ kind: 'attention', count: 1, total: 2 },
			{ kind: 'waiting', count: 1, total: 2 },
			{ kind: 'none', count: 0, total: 0 },
		]);
	});

	test('sums tokens and spans recorded stages', () => {
		const apps = [
			lane(LaneStage.Review, 'done', { usage: { inputTokens: 100, outputTokens: 50 }, stages: [{ stage: LaneStage.Agent, status: 'done', startedAt: 10, finishedAt: 40 }] }),
			lane(LaneStage.Review, 'done', { usage: { inputTokens: 5, outputTokens: 5 }, stages: [{ stage: LaneStage.Ci, status: 'running', startedAt: 70 }] }),
		];

		assert.deepStrictEqual(taskFacts({ apps }), { tokens: 160, duration: 60 });
	});
});
