/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { StepState } from './actionPlatformMissionControl.js';
import { LANE_STAGES, LaneStage } from './actionPlatformTasks.js';

export const enum PipelineGroup {
	Issue = 'issue',
	Agents = 'agents',
	Validation = 'validation',
	Git = 'git',
	Review = 'review',
	Merge = 'merge',
	Deploy = 'deploy',
}

export const PIPELINE_GROUPS: readonly { readonly group: PipelineGroup; readonly stages: readonly LaneStage[] }[] = [
	{ group: PipelineGroup.Issue, stages: [LaneStage.Issue, LaneStage.Worktree] },
	{ group: PipelineGroup.Agents, stages: [LaneStage.Agent] },
	{ group: PipelineGroup.Validation, stages: [LaneStage.Tests, LaneStage.Quality] },
	{ group: PipelineGroup.Git, stages: [LaneStage.Commit, LaneStage.Push, LaneStage.PullRequest] },
	{ group: PipelineGroup.Review, stages: [LaneStage.Ci, LaneStage.AutoReview, LaneStage.Review] },
	{ group: PipelineGroup.Merge, stages: [LaneStage.ReleaseDev, LaneStage.DeployDev, LaneStage.Merge] },
	{ group: PipelineGroup.Deploy, stages: [LaneStage.ReleaseProd, LaneStage.DeployProd] },
];

export type PipelineMode = 'full' | 'grouped' | 'scroll';

export const PIPELINE_STAGE_MIN_WIDTH = 64;
export const PIPELINE_GROUP_MIN_WIDTH = 72;

/**
 * Presentation that fits the container: every stage when there is room, groups when narrow, scroll only below that.
 */
export function pipelineMode(width: number, stages = LANE_STAGES.length, groups = PIPELINE_GROUPS.length): PipelineMode {
	if (width <= 0 || width >= stages * PIPELINE_STAGE_MIN_WIDTH) {
		return 'full';
	}

	if (width >= groups * PIPELINE_GROUP_MIN_WIDTH) {
		return 'grouped';
	}

	return 'scroll';
}

/**
 * State of a group: a failure, block, wait or run inside it always surfaces; done only when every stage settled.
 */
export function pipelineGroupState(states: readonly StepState[]): StepState {
	for (const candidate of ['failed', 'blocked', 'waiting', 'running'] as const) {
		if (states.includes(candidate)) {
			return candidate;
		}
	}

	if (states.length && states.every(state => state === 'skipped')) {
		return 'skipped';
	}

	if (states.length && states.every(state => state === 'done' || state === 'skipped')) {
		return 'done';
	}

	if (states.some(state => state === 'done' || state === 'partial')) {
		return 'partial';
	}

	return 'pending';
}

/**
 * Group that owns a stage.
 */
export function pipelineGroupOf(stage: LaneStage): PipelineGroup | undefined {
	return PIPELINE_GROUPS.find(entry => entry.stages.includes(stage))?.group;
}
