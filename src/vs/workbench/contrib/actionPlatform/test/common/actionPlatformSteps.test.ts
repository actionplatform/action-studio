/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AUTONOMY_LEVELS } from '../../common/actionPlatformAutonomy.js';
import { PIPELINE_PRESETS, pipelineStages } from '../../common/actionPlatformNewTaskPipeline.js';
import { parseStepPlan, planStepsPrompt } from '../../common/actionPlatformPlanner.js';
import { IRoutinePowers, normalizeEmailRecipients, normalizeFixedSteps, normalizeRoutine } from '../../common/actionPlatformRoutines.js';
import { buildStepPlan, capPlan, capPreset, customStep, ITaskStep, planFromPreset, stepEffect, stepGrants, stepNeedsApproval, validatePlan } from '../../common/actionPlatformSteps.js';
import { STEP_EFFECTS, STEP_TOOLS } from '../../common/actionPlatformStepTools.js';
import { draftLane, ITask, LaneStage, migrateTask, TASK_SCHEMA_VERSION, TaskState } from '../../common/actionPlatformTasks.js';

const NONE: IRoutinePowers = { issues: false, fix: false, pullRequest: false, ship: false };

const POWER_CASES: readonly IRoutinePowers[] = [
	NONE,
	{ ...NONE, issues: true },
	{ ...NONE, fix: true },
	{ ...NONE, pullRequest: true },
	{ ...NONE, ship: true },
	{ ...NONE, email: true },
];

function custom(id: string, tool: string): ITaskStep {
	return customStep(id, { title: id, instruction: `do ${id}`, tool }, false);
}

function builtin(stage: LaneStage): ITaskStep {
	return planFromPreset('full').find(step => step.stage === stage)!;
}

suite('ActionPlatform steps', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the plan of every preset has the same stages as its pipeline', () => {
		assert.deepStrictEqual({
			stages: PIPELINE_PRESETS.map(preset => planFromPreset(preset).map(step => step.stage)),
			kinds: [...new Set(PIPELINE_PRESETS.flatMap(preset => planFromPreset(preset).map(step => step.kind)))],
			full: planFromPreset('full').map(step => step.effect),
			audit: planFromPreset('audit').map(step => step.effect),
		}, {
			stages: PIPELINE_PRESETS.map(preset => [...pipelineStages(preset)]),
			kinds: ['builtin'],
			full: ['externalReversible', 'local', 'local', 'local', 'local', 'local', 'externalReversible', 'externalReversible', 'read', 'local', 'read', 'externalIrreversible', 'externalIrreversible', 'externalIrreversible', 'externalIrreversible', 'externalIrreversible'],
			audit: ['externalReversible', 'read', 'read', 'read'],
		});
	});

	test('the grants of each permission and autonomy accept only the effects they allow', () => {
		const steps = [custom('read', 'read'), custom('shell', 'shell'), builtin(LaneStage.Issue), builtin(LaneStage.Push), builtin(LaneStage.Merge), custom('email', 'email')];

		assert.deepStrictEqual(AUTONOMY_LEVELS.map(autonomy => POWER_CASES.map(powers => validatePlan(steps, stepGrants(powers, autonomy)).accepted.map(step => step.id))), [
			[['read', 'email'], ['read', 'issue', 'email'], ['read', 'shell', 'email'], ['read', 'shell', 'push', 'email'], ['read', 'email'], ['read', 'email']],
			[['read', 'email'], ['read', 'issue', 'email'], ['read', 'shell', 'email'], ['read', 'shell', 'push', 'email'], ['read', 'email'], ['read', 'email']],
			[['read', 'email'], ['read', 'issue', 'email'], ['read', 'shell', 'email'], ['read', 'shell', 'push', 'email'], ['read', 'shell', 'merge', 'email'], ['read', 'email']],
		]);
	});

	test('approval depends on the effect and the autonomy', () => {
		assert.deepStrictEqual(AUTONOMY_LEVELS.map(autonomy => STEP_EFFECTS.map(effect => stepNeedsApproval(effect, autonomy))), [
			[false, true, true, true],
			[false, false, false, true],
			[false, false, false, false],
		]);
	});

	test('unknown tools are refused and nothing in a step lowers its effect', () => {
		const all = stepGrants({ issues: true, fix: true, pullRequest: true, ship: true }, 'full');
		const forgedShell: ITaskStep = { ...custom('forged', 'shell'), effect: 'read' };
		const forgedMerge: ITaskStep = { ...builtin(LaneStage.Merge), effect: 'read' };
		const result = validatePlan([custom('ftp', 'ftp'), custom('none', ''), custom('hook', 'webhook')], all);

		assert.deepStrictEqual({
			effects: [custom('ftp', 'ftp').effect, stepEffect(forgedShell), stepEffect(forgedMerge), stepEffect(custom('read', 'read'))],
			refused: result.refused.map(refusal => [refusal.step.id, refusal.reason]),
			readOnlyBlocked: validatePlan([forgedShell], stepGrants(NONE, 'full')).accepted.length,
		}, {
			effects: ['externalIrreversible', 'local', 'externalIrreversible', 'read'],
			refused: [
				['ftp', 'The tool "ftp" is not in the step catalog.'],
				['none', 'The tool "" is not in the step catalog.'],
			],
			readOnlyBlocked: 0,
		});
	});

	test('stored email and webhook steps run as agent steps and the planner never offers them', () => {
		const legacy = [custom('email', 'email'), custom('hook', 'webhook')];

		assert.deepStrictEqual({
			effects: legacy.map(step => stepEffect(step)),
			refused: validatePlan(legacy, stepGrants(NONE, 'full')).refused.length,
			catalog: STEP_TOOLS.map(tool => tool.id),
		}, {
			effects: ['externalIrreversible', 'externalIrreversible'],
			refused: 0,
			catalog: ['read', 'shell', 'agent'],
		});
	});

	test('agent steps declare their effect, are never refused by powers and wait for approval by autonomy', () => {
		const declared = (effect: string | undefined) => customStep('s', { title: 's', instruction: 'make coffee', tool: 'agent', effect }, false);
		const steps = [declared('read'), declared('local'), declared('externalReversible'), declared('externalIrreversible'), declared(undefined), declared('bogus')];
		const parsed = parseStepPlan('{"steps": [{"title": "Mail", "instruction": "Email the report", "tool": "agent", "effect": "externalIrreversible"}]}');
		const fixed = normalizeFixedSteps([{ title: 'F', instruction: 'f', tool: 'agent', effect: 'local' }, { title: 'G', instruction: 'g', tool: 'agent', effect: 'nope' }]);

		assert.deepStrictEqual({
			effects: steps.map(step => stepEffect(step)),
			refused: AUTONOMY_LEVELS.map(autonomy => validatePlan(steps, stepGrants(NONE, autonomy)).refused.length),
			approval: AUTONOMY_LEVELS.map(autonomy => steps.map(step => stepNeedsApproval(stepEffect(step), autonomy))),
			parsed: parsed?.steps,
			fixed: buildStepPlan('audit', [], fixed).filter(step => step.fixed).map(step => step.effect),
			prompt: planStepsPrompt('t', 'd', 'audit', STEP_TOOLS, 8).includes('MUST become a step'),
		}, {
			effects: ['read', 'local', 'externalReversible', 'externalIrreversible', 'externalIrreversible', 'externalIrreversible'],
			refused: [0, 0, 0],
			approval: [
				[false, true, true, true, true, true],
				[false, false, false, true, true, true],
				[false, false, false, false, false, false],
			],
			parsed: [{ title: 'Mail', instruction: 'Email the report', tool: 'agent', effect: 'externalIrreversible', inputFrom: undefined }],
			fixed: ['local', 'externalIrreversible'],
			prompt: true,
		});
	});

	test('a preset is capped by the routine permissions', () => {
		const cases: readonly [IRoutinePowers, 'safe' | 'full'][] = [[NONE, 'full'], [{ ...NONE, fix: true }, 'full'], [{ ...NONE, pullRequest: true }, 'full'], [{ ...NONE, ship: true }, 'full'], [{ ...NONE, ship: true }, 'safe']];

		assert.deepStrictEqual(cases.map(([powers, autonomy]) => PIPELINE_PRESETS.map(preset => capPreset(preset, powers, autonomy))), [
			['audit', 'audit', 'audit', 'audit', 'audit', 'audit'],
			['agentOnly', 'agentOnly', 'agentOnly', 'agentOnly', 'audit', 'agentOnly'],
			['pullRequest', 'pullRequest', 'pullRequest', 'agentOnly', 'audit', 'pullRequest'],
			['full', 'testRelease', 'pullRequest', 'agentOnly', 'audit', 'full'],
			['audit', 'audit', 'audit', 'audit', 'audit', 'audit'],
		]);
	});

	test('a plan chains inputs, appends fixed steps and caps the agent steps', () => {
		const plan = buildStepPlan('audit', [{ title: 'A', instruction: 'a', tool: 'read' }, { title: 'B', instruction: 'b', tool: 'read', inputFrom: ['agent', 'nope'] }], [{ title: 'F', instruction: 'f', tool: 'email' }]);
		const many = buildStepPlan('audit', Array.from({ length: 10 }, (_, index) => ({ title: `S${index}`, instruction: 'x', tool: 'read' })), [{ title: 'F', instruction: 'f', tool: 'read', inputFrom: ['step10'] }]);
		const capped = capPlan([custom('a', 'read'), { ...custom('b', 'read'), inputFrom: ['a'] }], 1);

		assert.deepStrictEqual({
			plan: plan.map(step => [step.id, step.inputFrom, step.fixed]),
			many: many.filter(step => step.kind === 'custom').map(step => step.id),
			lastInput: many[many.length - 1].inputFrom,
			capped: capped.map(step => step.id),
		}, {
			plan: [['issue', undefined, undefined], ['worktree', undefined, undefined], ['agent', undefined, undefined], ['commit', undefined, undefined], ['step1', ['commit'], undefined], ['step2', ['agent'], undefined], ['fixed1', ['step2'], true]],
			many: ['step1', 'step2', 'step3', 'step4', 'step5', 'step6', 'step7', 'step8', 'fixed1'],
			lastInput: [],
			capped: ['a'],
		});
	});

	test('the step planner lists the allowed presets and tools and parses only valid steps', () => {
		const prompt = planStepsPrompt('t', 'd', 'pullRequest', STEP_TOOLS, 8);

		assert.deepStrictEqual({
			presets: prompt.includes('"audit", "agentOnly", "pullRequest"') && !prompt.includes('"full"'),
			tools: STEP_TOOLS.every(tool => prompt.includes(`- "${tool.id}"`)) && prompt.includes('The engine enforces the effect'),
			parsed: [
				parseStepPlan('Plan: {"preset": "pullRequest", "reason": " r ", "steps": [{"title": " A ", "instruction": "do", "tool": "read", "input": ["agent", 3]}, {"title": "", "instruction": "x", "tool": "read"}]}'),
				parseStepPlan('{"preset": "auto"}'),
				parseStepPlan('not json'),
			],
		}, {
			presets: true,
			tools: true,
			parsed: [{ preset: 'pullRequest', reason: 'r', steps: [{ title: 'A', instruction: 'do', tool: 'read', effect: undefined, inputFrom: ['agent'] }] }, undefined, undefined],
		});
	});

	test('stored routines and tasks without steps keep their behavior', () => {
		const routine = normalizeRoutine({ id: 'R-1', name: 'n', powers: { issues: true, fix: true, pullRequest: true, ship: false } });
		const task: ITask = { id: 'T-1', schemaVersion: TASK_SCHEMA_VERSION, title: 't', description: 'd', organizationId: 'o', projectId: 'p', apps: [draftLane({ appId: 'api', appName: 'api' }, 'claude')], state: TaskState.Draft, createdAt: 1, updatedAt: 1, createdBy: 'me', defaultsSnapshot: {}, archived: false };
		const malformed = migrateTask({ ...task, plan: [{ id: 'x' }, custom('ok', 'read')], stepPolicy: 'bad', apps: [{ ...task.apps[0], stepStates: 'bad' }] }).task!;

		assert.deepStrictEqual({
			routine: [routine.planMode, routine.powers, routine.fixedSteps, routine.emailRecipients],
			recipients: normalizeEmailRecipients([' Ops@Example.com ', 'bad', 'ops@example.com', 3]),
			fixed: normalizeFixedSteps([{ title: ' T ', instruction: 'i', tool: 'read' }, { title: '', instruction: 'i', tool: 'read' }, null]),
			task: migrateTask(task),
			malformed: [malformed.plan?.map(step => step.id), malformed.stepPolicy, malformed.apps[0].stepStates],
		}, {
			routine: ['fixed', { issues: true, fix: true, pullRequest: true, ship: false, email: false }, [], []],
			recipients: ['ops@example.com'],
			fixed: [{ title: 'T', instruction: 'i', tool: 'read' }],
			task: { task, readOnly: false },
			malformed: [['ok'], undefined, undefined],
		});
	});
});
