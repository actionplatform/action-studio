/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { AutonomyLevel } from './actionPlatformAutonomy.js';
import { pipelineStages } from './actionPlatformNewTaskPipeline.js';
import { effectivePowers, IRoutineFixedStep, IRoutinePowers, routinePipelinePreset } from './actionPlatformRoutines.js';
import { effectRank, IStepTool, StepEffect, stepTool } from './actionPlatformStepTools.js';
import { LaneStage, PipelinePreset } from './actionPlatformTasks.js';

export type StepKind = 'builtin' | 'custom';

/**
 * One step of a task plan: a built-in delivery stage or a custom step that runs an instruction with one catalog tool.
 */
export interface ITaskStep {
	readonly id: string;
	readonly kind: StepKind;
	readonly stage?: LaneStage;
	readonly title: string;
	readonly instruction?: string;
	readonly tool?: string;
	readonly effect: StepEffect;
	readonly inputFrom?: readonly string[];
	readonly fixed?: boolean;
}

export type StepStatus = 'pending' | 'waiting' | 'running' | 'done' | 'failed' | 'refused';

/**
 * The state of a step in one lane: its status, output, error and own log lines.
 */
export interface IStepState {
	readonly status: StepStatus;
	readonly output?: string;
	readonly error?: string;
	readonly approved?: boolean;
	readonly startedAt?: number;
	readonly finishedAt?: number;
	readonly log?: readonly string[];
}

/**
 * A step as the planner or the routine describes it, before the engine gives it an id and an effect.
 */
export interface IPlannedStep {
	readonly title: string;
	readonly instruction: string;
	readonly tool: string;
	readonly inputFrom?: readonly string[];
}

/**
 * What a task may do, copied from its routine when the task is created.
 */
export interface IStepPolicy {
	readonly powers: IRoutinePowers;
	readonly emailRecipients: readonly string[];
	readonly fixedSteps: readonly IRoutineFixedStep[];
}

/**
 * The effects a plan may have, derived from the routine permissions and its autonomy.
 */
export interface IStepGrants {
	readonly local: boolean;
	readonly issues: boolean;
	readonly pullRequest: boolean;
	readonly ship: boolean;
	readonly email: boolean;
	readonly emailRecipients: readonly string[];
}

export interface IStepRefusal {
	readonly step: ITaskStep;
	readonly reason: string;
}

export interface IPlanValidation {
	readonly accepted: readonly ITaskStep[];
	readonly refused: readonly IStepRefusal[];
}

export const MAX_PLAN_STEPS = 8;

const PRESET_ORDER: readonly PipelinePreset[] = ['audit', 'agentOnly', 'pullRequest', 'testRelease', 'full'];

const AUDIT_READ_STAGES: ReadonlySet<LaneStage> = new Set([LaneStage.Worktree, LaneStage.Agent, LaneStage.Tests, LaneStage.Quality, LaneStage.Commit, LaneStage.AutoReview]);

/**
 * The effect of a built-in stage; an audit only reads, except for the issues it opens.
 */
export function builtinStepEffect(stage: LaneStage, preset?: PipelinePreset): StepEffect {
	if (preset === 'audit' && AUDIT_READ_STAGES.has(stage)) {
		return 'read';
	}

	switch (stage) {
		case LaneStage.Issue:
		case LaneStage.Push:
		case LaneStage.PullRequest:
			return 'externalReversible';
		case LaneStage.ReleaseDev:
		case LaneStage.DeployDev:
		case LaneStage.Merge:
		case LaneStage.ReleaseProd:
		case LaneStage.DeployProd:
			return 'externalIrreversible';
		case LaneStage.Worktree:
		case LaneStage.Agent:
		case LaneStage.Tests:
		case LaneStage.Quality:
		case LaneStage.Commit:
		case LaneStage.AutoReview:
			return 'local';
		default:
			return 'read';
	}
}

/**
 * The effect the engine enforces for a step: the catalog effect of a custom step, never lower than the built-in map for a stage.
 */
export function stepEffect(step: Pick<ITaskStep, 'kind' | 'stage' | 'tool' | 'effect'>): StepEffect {
	if (step.kind === 'custom') {
		return stepTool(step.tool)?.effect ?? 'externalIrreversible';
	}

	if (!step.stage) {
		return 'externalIrreversible';
	}

	const floor = builtinStepEffect(step.stage, 'audit');

	return effectRank(step.effect) >= effectRank(floor) ? step.effect : floor;
}

/**
 * The built-in steps of a preset, in the same order as its pipeline stages.
 */
export function planFromPreset(preset: PipelinePreset): ITaskStep[] {
	return pipelineStages(preset).map(stage => ({ id: stage, kind: 'builtin', stage, title: stage, effect: builtinStepEffect(stage, preset) }));
}

/**
 * A custom step: its effect comes from the tool catalog, and a tool outside the catalog counts as irreversible.
 */
export function customStep(id: string, planned: IPlannedStep, fixed: boolean, inputFrom?: readonly string[]): ITaskStep {
	const tool = stepTool(planned.tool);

	return {
		id,
		kind: 'custom',
		title: planned.title,
		instruction: planned.instruction,
		tool: planned.tool,
		effect: tool?.effect ?? 'externalIrreversible',
		inputFrom: inputFrom?.length ? inputFrom : undefined,
		fixed: fixed || undefined,
	};
}

/**
 * Keeps every built-in and fixed step and at most `max` steps chosen by the agent; inputs pointing at dropped steps are removed.
 */
export function capPlan(steps: readonly ITaskStep[], max = MAX_PLAN_STEPS): ITaskStep[] {
	let chosen = 0;
	const kept = steps.filter(step => step.kind === 'builtin' || step.fixed || chosen++ < max);
	const ids = new Set(kept.map(step => step.id));

	return kept.map(step => step.inputFrom && step.inputFrom.some(id => !ids.has(id)) ? { ...step, inputFrom: step.inputFrom.filter(id => ids.has(id)) } : step);
}

/**
 * The plan of a task: the built-in steps of the preset, then the agent steps, then the routine fixed steps, capped.
 * A step without valid inputs receives the output of the step before it.
 */
export function buildStepPlan(preset: PipelinePreset, planned: readonly IPlannedStep[], fixedSteps: readonly IPlannedStep[] = [], max = MAX_PLAN_STEPS): ITaskStep[] {
	const steps: ITaskStep[] = planFromPreset(preset);
	const add = (entry: IPlannedStep, id: string, fixed: boolean) => {
		const known = new Set(steps.map(step => step.id));
		const inputs = (entry.inputFrom ?? []).filter(input => known.has(input));
		const previous = steps[steps.length - 1]?.id;

		steps.push(customStep(id, entry, fixed, inputs.length ? inputs : previous ? [previous] : undefined));
	};

	planned.forEach((entry, index) => add(entry, `step${index + 1}`, false));
	fixedSteps.forEach((entry, index) => add(entry, `fixed${index + 1}`, true));

	return capPlan(steps, max);
}

/**
 * The grants of a routine: issues and pull requests are reversible, shipping is irreversible and needs Full autonomy, email is allowed only for the email tool.
 */
export function stepGrants(powers: IRoutinePowers, autonomy: AutonomyLevel, emailRecipients: readonly string[] = []): IStepGrants {
	const effective = effectivePowers(powers, autonomy);

	return {
		local: powers.fix || powers.pullRequest || effective.ship,
		issues: powers.issues,
		pullRequest: powers.pullRequest,
		ship: effective.ship,
		email: powers.email === true,
		emailRecipients,
	};
}

function toolRefusal(tool: IStepTool | undefined, step: ITaskStep, grants: IStepGrants): string | undefined {
	if (!tool) {
		return localize('actionPlatform.steps.unknownTool', "The tool \"{0}\" is not in the step catalog.", step.tool ?? '');
	}

	if (tool.requires.includes('webhookUrl')) {
		return localize('actionPlatform.steps.noWebhook', "No webhook is configured for this routine.");
	}

	if (tool.id === 'email' && !grants.email) {
		return localize('actionPlatform.steps.noEmail', "The routine is not allowed to send email.");
	}

	if (tool.requires.includes('emailRecipients') && !grants.emailRecipients.length) {
		return localize('actionPlatform.steps.noRecipients', "The routine has no email recipients configured.");
	}

	return undefined;
}

/**
 * Why the grants refuse a step, or undefined when they allow it.
 */
export function stepRefusal(step: ITaskStep, grants: IStepGrants): string | undefined {
	const tool = step.kind === 'custom' ? stepTool(step.tool) : undefined;

	if (step.kind === 'custom') {
		const refusal = toolRefusal(tool, step, grants);

		if (refusal) {
			return refusal;
		}
	}

	switch (stepEffect(step)) {
		case 'read':
			return undefined;
		case 'local':
			return grants.local ? undefined : localize('actionPlatform.steps.noLocal', "The routine is not allowed to change files.");
		case 'externalReversible':
			if (step.stage === LaneStage.Issue) {
				return grants.issues ? undefined : localize('actionPlatform.steps.noIssues', "The routine is not allowed to create issues.");
			}

			if (step.stage === LaneStage.Push || step.stage === LaneStage.PullRequest) {
				return grants.pullRequest ? undefined : localize('actionPlatform.steps.noPullRequest', "The routine is not allowed to open pull requests.");
			}

			return grants.issues || grants.pullRequest ? undefined : localize('actionPlatform.steps.noReversible', "The routine is not allowed to change anything outside this machine.");
		case 'externalIrreversible':
			if (tool?.id === 'email') {
				return undefined;
			}

			return step.kind === 'builtin' && grants.ship ? undefined : localize('actionPlatform.steps.noShip', "The routine is not allowed to merge, release or deploy.");
	}
}

/**
 * Splits a plan into the steps the grants allow and the ones they refuse; a step fed by a refused step is refused too.
 */
export function validatePlan(steps: readonly ITaskStep[], grants: IStepGrants): IPlanValidation {
	const accepted: ITaskStep[] = [];
	const refused: IStepRefusal[] = [];
	const refusedIds = new Set<string>();

	for (const step of steps) {
		const source = step.inputFrom?.find(id => refusedIds.has(id));
		const reason = stepRefusal(step, grants) ?? (source ? localize('actionPlatform.steps.refusedInput', "It needs the output of the refused step {0}.", source) : undefined);

		if (reason) {
			refused.push({ step, reason });
			refusedIds.add(step.id);
		} else {
			accepted.push(step);
		}
	}

	return { accepted, refused };
}

/**
 * Whether a step waits for a human first: Ask approves everything that is not a read, Safe approves irreversible steps, Full approves nothing.
 */
export function stepNeedsApproval(effect: StepEffect, autonomy: AutonomyLevel): boolean {
	switch (autonomy) {
		case 'ask': return effect !== 'read';
		case 'safe': return effect === 'externalIrreversible';
		default: return false;
	}
}

/**
 * The preset no further than the routine permissions allow; `auto` becomes that limit.
 */
export function capPreset(preset: PipelinePreset, powers: IRoutinePowers, autonomy: AutonomyLevel): PipelinePreset {
	const limit = routinePipelinePreset(powers, autonomy);

	if (preset === 'auto') {
		return limit;
	}

	return PRESET_ORDER.indexOf(preset) <= PRESET_ORDER.indexOf(limit) ? preset : limit;
}

/**
 * The prompt of a custom step: only its instruction, the outputs it declared as inputs and the rules of its tool.
 */
export function customStepPrompt(step: ITaskStep, inputs: readonly { readonly id: string; readonly title: string; readonly output: string }[]): string {
	const tool = stepTool(step.tool);
	const rules = tool?.id === 'shell'
		? 'You may run commands and change files in this worktree only. Nothing may leave this machine: no push, pull request, release, deploy, email or network write.'
		: tool?.id === 'email'
			? 'Write only the body of the email as your final message. Do not send it and do not choose recipients: the engine sends it to the recipients configured on the routine. Do not change any file.'
			: 'Only read: do not change, create or delete any file and run only read-only commands.';
	const sections = [`# Step: ${step.title}`, '', step.instruction ?? ''];

	if (inputs.length) {
		sections.push('', '## Inputs');

		for (const input of inputs) {
			sections.push('', `### ${input.title} (${input.id})`, '', input.output.trim() || '(no output)');
		}
	}

	sections.push('', '## Rules', '', `Tool: ${tool?.id ?? 'none'}. ${rules}`, 'The engine enforces what this step may do. Finish with a short report of what you did as your final message.');

	return sections.join('\n');
}
