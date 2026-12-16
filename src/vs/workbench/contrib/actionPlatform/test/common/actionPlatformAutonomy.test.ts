/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { autonomyGates, isRepeatedFailure, normalizeAutonomy, taskElapsedMinutes } from '../../common/actionPlatformAutonomy.js';
import { IStageRecord, LaneStage } from '../../common/actionPlatformTasks.js';

suite('ActionPlatform autonomy', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const failed = (stage: LaneStage, message: string): IStageRecord => ({ stage, status: 'failed', startedAt: 1, error: { kind: 'platform', message } });

	test('each level gates its stages and unknown values run fully', () => {
		assert.deepStrictEqual([normalizeAutonomy('ask'), normalizeAutonomy('safe'), normalizeAutonomy('x'), normalizeAutonomy(undefined)].map(level => autonomyGates(level)), [
			[LaneStage.Push, LaneStage.ReleaseDev, LaneStage.Merge, LaneStage.ReleaseProd],
			[LaneStage.Merge, LaneStage.ReleaseProd],
			[],
			[],
		]);
	});

	test('the elapsed time counts from the earliest stage of any lane', () => {
		const apps = [{ stages: [{ stage: LaneStage.Issue, status: 'done' as const, startedAt: 120_000 }] }, { stages: [{ stage: LaneStage.Issue, status: 'done' as const, startedAt: 60_000 }] }, {}];

		assert.deepStrictEqual([taskElapsedMinutes({ apps: apps as never }, 60_000 + 5 * 60_000), taskElapsedMinutes({ apps: [{}] as never }, 1_000_000)], [5, 0]);
	});

	test('a failure that repeats the last two at the same stage is stuck, ignoring numbers', () => {
		const lane = { stages: [failed(LaneStage.Ci, 'CI run 11 failed\nlog'), failed(LaneStage.Ci, 'CI run 12 failed\nlog')] };

		assert.deepStrictEqual([
			isRepeatedFailure(lane, LaneStage.Ci, 'CI run 13 failed\nother log'),
			isRepeatedFailure(lane, LaneStage.Ci, 'The merge conflicted'),
			isRepeatedFailure(lane, LaneStage.Tests, 'CI run 13 failed'),
			isRepeatedFailure({ stages: [] }, LaneStage.Ci, 'CI run 13 failed'),
			isRepeatedFailure({ stages: [lane.stages[1]] }, LaneStage.Ci, 'CI run 13 failed'),
		], [true, false, false, false, false]);
	});
});
