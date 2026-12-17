/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { AutonomyLevel } from '../common/actionPlatformAutonomy.js';
import { parseEmailRecipients, planHint } from '../common/actionPlatformPlanHint.js';
import { IRoutineFixedStep, IRoutinePowers, RoutinePlanMode } from '../common/actionPlatformRoutines.js';
import { effectLabel, STEP_TOOLS } from '../common/actionPlatformStepTools.js';
import { ITask } from '../common/actionPlatformTasks.js';
import { button, stageLabel } from './actionPlatformMissionControlParts.js';

export const MAX_FIXED_STEPS = 4;

export interface IRoutinePlanDraft {
	autonomy: AutonomyLevel;
	powers: IRoutinePowers;
	planMode: RoutinePlanMode;
	fixedSteps: IRoutineFixedStep[];
	emailText: string;
}

const PLAN_MODES: readonly RoutinePlanMode[] = ['auto', 'fixed'];

function planModeLabel(mode: RoutinePlanMode): string {
	return mode === 'auto' ? localize('actionPlatform.routine.planAuto', "Auto") : localize('actionPlatform.routine.planFixed', "Fixed");
}

function planModeHint(mode: RoutinePlanMode): string {
	return mode === 'auto'
		? localize('actionPlatform.routine.planAutoHint', "The agent plans the steps of each run within these permissions.")
		: localize('actionPlatform.routine.planFixedHint', "Every run follows the pipeline these permissions allow, with no extra planning.");
}

function codiconClass(icon: ThemeIcon): string {
	return `.${ThemeIcon.asClassName(icon).split(' ').join('.')}`;
}

/**
 * The plan panel of the routine form: plan mode, email recipients, the fixed steps and the reach the permissions give.
 */
export function renderPlanPanel(parent: HTMLElement, store: DisposableStore, draft: IRoutinePlanDraft, rerender: (focus: string) => void): void {
	const section = append(parent, $('.ap-rt-panel'));
	const head = append(section, $('.ap-rt-section-head'));

	append(head, $(`span.ap-rt-section-icon${ThemeIcon.asCSSSelector(Codicon.listOrdered)}`)).setAttribute('aria-hidden', 'true');
	append(head, $('h2')).textContent = localize('actionPlatform.routine.plan', "Plan");

	const group = append(section, $('.ap-rt-segmented.two'));

	group.setAttribute('role', 'radiogroup');
	group.setAttribute('aria-label', localize('actionPlatform.routine.planMode', "Plan mode"));

	for (const mode of PLAN_MODES) {
		const option = button(group, `.ap-rt-segment${draft.planMode === mode ? '.selected' : ''}`, planModeLabel(mode), store, () => {
			draft.planMode = mode;
			rerender(`plan-${mode}`);
		});

		option.dataset.focus = `plan-${mode}`;
		option.tabIndex = draft.planMode === mode ? 0 : -1;
		option.setAttribute('role', 'radio');
		option.setAttribute('aria-checked', String(draft.planMode === mode));
	}

	append(section, $('.ap-rt-hint')).textContent = planModeHint(draft.planMode);

	const hint = append(section, $('.ap-rt-hint'));
	const updateHint = () => hint.textContent = planHint(draft.powers, draft.autonomy, parseEmailRecipients(draft.emailText));

	updateHint();

	if (draft.powers.email) {
		const field = append(section, $('label.ap-rt-field'));

		append(field, $('span.ap-rt-label')).textContent = localize('actionPlatform.routine.emailRecipients', "Email recipients");

		const recipients = append(field, $('textarea')) as HTMLTextAreaElement;

		recipients.value = draft.emailText;
		recipients.rows = 2;
		recipients.dataset.focus = 'emailRecipients';
		recipients.placeholder = localize('actionPlatform.routine.emailRecipientsPlaceholder', "one@example.com, two@example.com");
		store.add(addDisposableListener(recipients, EventType.INPUT, () => {
			draft.emailText = recipients.value;
			updateHint();
		}));
		append(field, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.emailRecipientsHint', "Separate addresses with commas or new lines. Emails go only to these addresses.");
	}

	renderFixedSteps(section, store, draft, rerender);
}

function renderFixedSteps(section: HTMLElement, store: DisposableStore, draft: IRoutinePlanDraft, rerender: (focus: string) => void): void {
	append(section, $('.ap-rt-label')).textContent = localize('actionPlatform.routine.fixedSteps', "Fixed steps");

	const list = append(section, $('.ap-rt-steps'));

	list.setAttribute('role', 'list');

	draft.fixedSteps.forEach((step, index) => {
		const row = append(list, $('.ap-rt-step-row'));
		const top = append(row, $('.ap-rt-step-top'));
		const title = append(top, $('input')) as HTMLInputElement;
		const tool = append(top, $('select')) as HTMLSelectElement;
		const instruction = append(row, $('textarea')) as HTMLTextAreaElement;

		row.setAttribute('role', 'listitem');
		title.value = step.title;
		title.dataset.focus = `step-title-${index}`;
		title.placeholder = localize('actionPlatform.routine.stepTitle', "Step title");
		title.setAttribute('aria-label', localize('actionPlatform.routine.stepTitleLabel', "Title of step {0}", index + 1));
		store.add(addDisposableListener(title, EventType.INPUT, () => draft.fixedSteps[index] = { ...draft.fixedSteps[index], title: title.value }));

		for (const entry of STEP_TOOLS) {
			tool.add(new Option(localize('actionPlatform.routine.stepToolOption', "{0} ({1})", entry.label, effectLabel(entry.effect)), entry.id));
		}

		tool.value = step.tool;
		tool.dataset.focus = `step-tool-${index}`;
		tool.setAttribute('aria-label', localize('actionPlatform.routine.stepToolLabel', "Tool of step {0}", index + 1));
		store.add(addDisposableListener(tool, EventType.CHANGE, () => draft.fixedSteps[index] = { ...draft.fixedSteps[index], tool: tool.value }));

		const remove = button(top, `.ap-rt-icon-btn${codiconClass(Codicon.trash)}`, '', store, () => {
			draft.fixedSteps.splice(index, 1);
			rerender('step-add');
		});

		remove.title = localize('actionPlatform.routine.removeStep', "Remove Step");
		remove.setAttribute('aria-label', localize('actionPlatform.routine.removeStepNamed', "Remove step {0}", index + 1));

		instruction.value = step.instruction;
		instruction.rows = 2;
		instruction.dataset.focus = `step-instruction-${index}`;
		instruction.placeholder = localize('actionPlatform.routine.stepInstruction', "What this step should do");
		instruction.setAttribute('aria-label', localize('actionPlatform.routine.stepInstructionLabel', "Instruction of step {0}", index + 1));
		store.add(addDisposableListener(instruction, EventType.INPUT, () => draft.fixedSteps[index] = { ...draft.fixedSteps[index], instruction: instruction.value }));
	});

	const add = button(section, '.ap-rt-btn.small', localize('actionPlatform.routine.addStep', "Add Step"), store, () => {
		draft.fixedSteps.push({ title: '', instruction: '', tool: STEP_TOOLS[0].id });
		rerender(`step-title-${draft.fixedSteps.length - 1}`);
	});

	add.dataset.focus = 'step-add';
	add.disabled = draft.fixedSteps.length >= MAX_FIXED_STEPS;
	append(section, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.fixedStepsHint', "Run after the steps the agent chooses, on every run. Rows without a title and an instruction are dropped. Up to {0}.", MAX_FIXED_STEPS);
}

/**
 * The plan each task of a routine run chose: step titles with the effect of each step.
 */
export function renderRunPlans(parent: HTMLElement, tasks: readonly ITask[]): void {
	for (const task of tasks) {
		const plan = append(parent, $('.ap-rt-run-plan'));
		const title = tasks.length > 1 ? localize('actionPlatform.routine.runPlanTask', "Plan of {0}", task.id) : localize('actionPlatform.routine.runPlan', "Plan");

		append(plan, $('.ap-rt-run-plan-title')).textContent = title;

		const list = append(plan, $('ul.ap-rt-run-plan-list'));

		for (const step of task.plan ?? []) {
			const item = append(list, $('li.ap-rt-run-plan-step'));

			append(item, $('span.ap-rt-run-plan-name')).textContent = step.kind === 'builtin' && step.stage ? stageLabel(step.stage) : step.title;
			append(item, $(`span.ap-rt-run-plan-effect.${step.effect}`)).textContent = effectLabel(step.effect);
		}
	}
}
