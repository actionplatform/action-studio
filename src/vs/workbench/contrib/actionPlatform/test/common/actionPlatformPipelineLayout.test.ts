/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { inspectPlanStep, laneForStep, PIPELINE_GROUPS, pipelineGroupOf, pipelineGroupState, pipelineMode, planPipelineMode, planStepViews, stepStatusState } from '../../common/actionPlatformPipelineLayout.js';
import { customStep, planFromPreset } from '../../common/actionPlatformSteps.js';
import { draftLane, ITaskApp, LANE_STAGES, LaneStage } from '../../common/actionPlatformTasks.js';

function lane(appId: string, extra: Partial<ITaskApp> = {}): ITaskApp {
	return { ...draftLane({ appId, appName: appId }, 'claude'), ...extra };
}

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

	test('maps custom step statuses to pipeline states', () => {
		assert.deepStrictEqual((['pending', 'waiting', 'running', 'done', 'failed', 'refused'] as const).map(stepStatusState).concat(stepStatusState(undefined)), ['pending', 'waiting', 'running', 'done', 'failed', 'blocked', 'pending']);
	});

	test('plan views read builtin stages and custom step states per lane', () => {
		const plan = [...planFromPreset('agentOnly'), customStep('step1', { title: 'Summarize', instruction: 'x', tool: 'read' }, false)];
		const apps = [
			lane('a', { stepStates: { step1: { status: 'done', startedAt: 10, finishedAt: 40 } } }),
			lane('b', { stepStates: { step1: { status: 'failed', startedAt: 20, finishedAt: 25 } } }),
			lane('c'),
		];
		const view = planStepViews(plan, apps).find(entry => entry.step.id === 'step1')!;

		assert.deepStrictEqual({ ids: planStepViews(plan, apps).map(entry => entry.step.id), state: view.state, done: view.done, total: view.total, mixed: view.mixed, at: view.at, duration: view.duration }, {
			ids: plan.map(step => step.id),
			state: 'failed',
			done: 1,
			total: 3,
			mixed: true,
			at: 40,
			duration: 30,
		});
	});

	test('plan mode scrolls only when the steps do not fit', () => {
		assert.deepStrictEqual([0, 640, 200].map(width => planPipelineMode(width, 10)), ['full', 'full', 'scroll']);
	});

	test('inspects the log, output and error of a custom step', () => {
		const apps = [lane('a'), lane('b', { stepStates: { step1: { status: 'failed', error: 'boom', log: ['one', 'two'] } } })];

		assert.deepStrictEqual({
			inspection: inspectPlanStep(apps[1], 'step1'),
			empty: inspectPlanStep(apps[0], 'step1'),
			picked: laneForStep(apps, 'step1', 'a')?.appId,
			selected: laneForStep(apps, 'other', 'a')?.appId,
			first: laneForStep(apps, 'other', undefined)?.appId,
		}, {
			inspection: { status: 'failed', output: undefined, error: 'boom', log: ['one', 'two'], startedAt: undefined, finishedAt: undefined },
			empty: { status: undefined, output: undefined, error: undefined, log: [], startedAt: undefined, finishedAt: undefined },
			picked: 'b',
			selected: 'a',
			first: 'a',
		});
	});
});
