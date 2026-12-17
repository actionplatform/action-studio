/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { aggregateStep, StepState } from './actionPlatformMissionControl.js';
import { IStepState, ITaskStep, StepStatus } from './actionPlatformSteps.js';
import { ITaskApp, LANE_STAGES, LaneStage } from './actionPlatformTasks.js';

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

/**
 * The pipeline state that shows a custom step status.
 */
export function stepStatusState(status: StepStatus | undefined): StepState {
	switch (status) {
		case 'done': return 'done';
		case 'running': return 'running';
		case 'failed': return 'failed';
		case 'waiting': return 'waiting';
		case 'refused': return 'blocked';
		default: return 'pending';
	}
}

/**
 * One step of a task plan as the pipeline shows it, across every lane of the round.
 */
export interface IPlanStepView {
	readonly step: ITaskStep;
	readonly state: StepState;
	readonly done: number;
	readonly total: number;
	readonly mixed: boolean;
	readonly at?: number;
	readonly duration?: number;
}

function laneStepStatus(lane: ITaskApp, stepId: string): IStepState | undefined {
	return lane.stepStates?.[stepId];
}

/**
 * The views of a plan: a built-in step reads the stage records, a custom step reads the step state of each lane.
 */
export function planStepViews(plan: readonly ITaskStep[], apps: readonly ITaskApp[]): IPlanStepView[] {
	return plan.map(step => {
		if (step.kind === 'builtin' && step.stage) {
			const view = aggregateStep(apps, step.stage);

			return { step, state: view.state, done: view.done, total: view.total, mixed: view.mixed, at: view.at, duration: view.duration };
		}

		const entries = apps.map(lane => laneStepStatus(lane, step.id));
		const states = entries.map(entry => stepStatusState(entry?.status));
		const done = states.filter(state => state === 'done').length;
		const times = entries.filter((entry): entry is IStepState => !!entry);
		const at = times.reduce<number | undefined>((latest, entry) => {
			const time = entry.finishedAt ?? entry.startedAt;

			return time !== undefined && (latest === undefined || time > latest) ? time : latest;
		}, undefined);
		const duration = times.reduce<number | undefined>((longest, entry) => {
			const value = entry.startedAt !== undefined && entry.finishedAt !== undefined ? entry.finishedAt - entry.startedAt : undefined;

			return value !== undefined && (longest === undefined || value > longest) ? value : longest;
		}, undefined);

		return { step, state: pipelineGroupState(states), done, total: states.length, mixed: states.some(state => state !== states[0]), at, duration };
	});
}

/**
 * Presentation of a plan pipeline: every step when there is room, scroll below that.
 */
export function planPipelineMode(width: number, steps: number): PipelineMode {
	return width <= 0 || width >= steps * PIPELINE_STAGE_MIN_WIDTH ? 'full' : 'scroll';
}

export interface IStepInspection {
	readonly status?: StepStatus;
	readonly output?: string;
	readonly error?: string;
	readonly log: readonly string[];
	readonly startedAt?: number;
	readonly finishedAt?: number;
}

/**
 * The log lines, output and error of a custom step in one lane.
 */
export function inspectPlanStep(lane: ITaskApp, stepId: string): IStepInspection {
	const entry = laneStepStatus(lane, stepId);

	return { status: entry?.status, output: entry?.output, error: entry?.error, log: entry?.log ?? [], startedAt: entry?.startedAt, finishedAt: entry?.finishedAt };
}

/**
 * The lane to inspect for a step: the selected one when it has the step, else the first lane that ran it, else the first lane.
 */
export function laneForStep(apps: readonly ITaskApp[], stepId: string, selected: string | undefined): ITaskApp | undefined {
	return apps.find(lane => lane.appId === selected && laneStepStatus(lane, stepId)) ?? apps.find(lane => laneStepStatus(lane, stepId)) ?? apps.find(lane => lane.appId === selected) ?? apps[0];
}
