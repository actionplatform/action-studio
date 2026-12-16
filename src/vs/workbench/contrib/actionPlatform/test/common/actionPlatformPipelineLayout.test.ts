/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PIPELINE_GROUPS, pipelineGroupOf, pipelineGroupState, pipelineMode } from '../../common/actionPlatformPipelineLayout.js';
import { LANE_STAGES, LaneStage } from '../../common/actionPlatformTasks.js';

suite('ActionPlatform pipeline layout', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('groups cover every stage once and in order', () => {
		assert.deepStrictEqual(PIPELINE_GROUPS.flatMap(entry => entry.stages), [...LANE_STAGES]);
	});

	test('picks the mode from the container width', () => {
		assert.deepStrictEqual([0, 2000, 1024, 600, 504, 300].map(width => pipelineMode(width)), ['full', 'full', 'full', 'grouped', 'grouped', 'scroll']);
	});

	test('never hides a failure inside a group', () => {
		assert.deepStrictEqual({
			failed: pipelineGroupState(['done', 'failed', 'done']),
			waiting: pipelineGroupState(['done', 'waiting']),
			running: pipelineGroupState(['done', 'running', 'pending']),
			done: pipelineGroupState(['done', 'skipped']),
			skipped: pipelineGroupState(['skipped', 'skipped']),
			partial: pipelineGroupState(['done', 'pending']),
			pending: pipelineGroupState(['pending', 'skipped']),
			group: pipelineGroupOf(LaneStage.Ci),
		}, { failed: 'failed', waiting: 'waiting', running: 'running', done: 'done', skipped: 'skipped', partial: 'partial', pending: 'pending', group: 'review' });
	});
});
