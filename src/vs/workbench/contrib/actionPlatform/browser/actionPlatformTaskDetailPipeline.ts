/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode, DisposableResizeObserver, getWindow } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { aggregateStep, IAggregateStep, StepState } from '../common/actionPlatformMissionControl.js';
import { IPlanStepView, PIPELINE_GROUPS, PipelineGroup, pipelineGroupOf, pipelineGroupState, PipelineMode, pipelineMode, planPipelineMode, planStepViews } from '../common/actionPlatformPipelineLayout.js';
import { ITaskStep } from '../common/actionPlatformSteps.js';
import { effectLabel, stepTool } from '../common/actionPlatformStepTools.js';
import { ITaskApp, LANE_STAGES, LaneStage } from '../common/actionPlatformTasks.js';
import { button, formatElapsed, stageLabel } from './actionPlatformMissionControlParts.js';

export function stepStateLabel(state: StepState): string {
	switch (state) {
		case 'done': return localize('actionPlatform.mc.step.done', "Completed");
		case 'running': return localize('actionPlatform.mc.step.running', "Running");
		case 'failed': return localize('actionPlatform.mc.step.failed', "Failed");
		case 'blocked': return localize('actionPlatform.mc.step.blocked', "Blocked");
		case 'waiting': return localize('actionPlatform.mc.step.waiting', "Waiting for you");
		case 'pending': return localize('actionPlatform.mc.step.pending', "Pending");
		case 'skipped': return localize('actionPlatform.mc.step.skipped', "Skipped");
		case 'partial': return localize('actionPlatform.mc.step.partial', "Partially completed");
	}
}

export function stepIcon(state: StepState): ThemeIcon | undefined {
	switch (state) {
		case 'done': return Codicon.check;
		case 'running': return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'failed': return Codicon.error;
		case 'blocked': return Codicon.circleSlash;
		case 'waiting': return Codicon.bell;
		case 'skipped': return Codicon.dash;
		case 'partial': return Codicon.ellipsis;
		default: return undefined;
	}
}

function groupLabel(group: PipelineGroup): string {
	switch (group) {
		case PipelineGroup.Issue: return localize('actionPlatform.mc.group.issue', "Issue");
		case PipelineGroup.Agents: return localize('actionPlatform.mc.group.agents', "Agents");
		case PipelineGroup.Validation: return localize('actionPlatform.mc.group.validation', "Validation");
		case PipelineGroup.Git: return localize('actionPlatform.mc.group.git', "Git");
		case PipelineGroup.Review: return localize('actionPlatform.mc.group.review', "Review");
		case PipelineGroup.Merge: return localize('actionPlatform.mc.group.merge', "Merge");
		case PipelineGroup.Deploy: return localize('actionPlatform.mc.group.deploy', "Deploy");
	}
}

export interface ITaskDetailPipelineOptions {
	readonly apps: readonly ITaskApp[];
	readonly many: boolean;
	readonly closed: boolean;
	readonly roundIndex: number;
	readonly activeStage: LaneStage | undefined;
	readonly onSelectStage: (stage: LaneStage, active: boolean) => void;
	readonly plan?: readonly ITaskStep[];
	readonly activeStepId?: string;
	readonly onSelectStep?: (stepId: string, active: boolean) => void;
	readonly resizeObserverCtor?: typeof ResizeObserver;
}

/**
 * Horizontal task pipeline that shows every stage, or stage groups when the container is narrow.
 */
export class TaskDetailPipeline {

	private mode: PipelineMode | undefined;
	private openGroup: PipelineGroup | undefined;
	private readonly renderStore: DisposableStore;
	private readonly steps: Map<LaneStage, IAggregateStep>;
	private readonly track: HTMLElement;
	private readonly detail: HTMLElement;

	constructor(container: HTMLElement, private readonly options: ITaskDetailPipelineOptions, store: DisposableStore) {
		this.renderStore = store.add(new DisposableStore());
		this.steps = new Map(LANE_STAGES.map(stage => [stage, aggregateStep(options.apps, stage)]));
		this.openGroup = options.activeStage ? pipelineGroupOf(options.activeStage) : undefined;

		const root = append(container, $(`.ap-td-pipeline${options.closed ? '.closed' : ''}`));

		this.track = append(root, $('.ap-td-stepper'));
		this.track.setAttribute('role', 'list');
		this.track.setAttribute('aria-label', localize('actionPlatform.mc.pipeline', "Task pipeline"));
		this.detail = append(root, $('.ap-td-pipeline-detail'));

		const observer = store.add(new DisposableResizeObserver('actionPlatformTaskDetailPipeline', entries => {
			const width = entries[entries.length - 1]?.contentRect.width ?? root.clientWidth;

			this.layout(width);
		}, getWindow(container), { resizeObserverCtor: options.resizeObserverCtor }));

		store.add(observer.observe(root));
		this.layout(root.clientWidth);
	}

	private layout(width: number): void {
		const mode = this.options.plan ? planPipelineMode(width, this.options.plan.length) : pipelineMode(width);

		if (mode === this.mode) {
			return;
		}

		this.mode = mode;
		this.render();
	}

	private render(focus?: PipelineGroup): void {
		const scroll = this.track.scrollLeft;

		this.renderStore.clear();
		clearNode(this.track);
		clearNode(this.detail);
		this.track.classList.toggle('grouped', !this.options.plan && this.mode !== 'full');
		this.track.classList.toggle('scroll', this.mode === 'scroll');

		if (this.options.plan) {
			for (const view of planStepViews(this.options.plan, this.options.apps)) {
				this.renderPlanStep(this.track, view);
			}
		} else if (this.mode === 'full') {
			for (const stage of LANE_STAGES) {
				this.renderStage(this.track, stage);
			}
		} else {
			for (const entry of PIPELINE_GROUPS) {
				this.renderGroup(entry.group, entry.stages, focus);
			}

			const open = PIPELINE_GROUPS.find(entry => entry.group === this.openGroup);

			if (open) {
				const list = append(this.detail, $('.ap-td-stepper.sub'));

				list.setAttribute('role', 'list');
				list.setAttribute('aria-label', groupLabel(open.group));

				for (const stage of open.stages) {
					this.renderStage(list, stage);
				}
			}
		}

		this.track.scrollLeft = scroll;
	}

	private renderGroup(group: PipelineGroup, stages: readonly LaneStage[], focus: PipelineGroup | undefined): void {
		const views = stages.map(stage => this.steps.get(stage)!);
		const state = pipelineGroupState(views.map(view => view.state));
		const open = this.openGroup === group;
		const step = append(this.track, $(`.ap-td-step.${state}${open ? '.active' : ''}`));
		const control = button(step, '.ap-td-step-button', '', this.renderStore, () => {
			this.openGroup = open ? undefined : group;
			this.render(group);
		});
		const details = views.map(view => `${stageLabel(view.stage)}: ${stepStateLabel(view.state)}`);

		step.setAttribute('role', 'listitem');
		this.renderDot(control, state);
		append(step, $('span.ap-td-step-line'));
		append(control, $('span.ap-td-step-name')).textContent = groupLabel(group);
		control.title = `${groupLabel(group)}: ${stepStateLabel(state)}\n${details.join('\n')}`;
		control.setAttribute('aria-label', control.title);
		control.setAttribute('aria-expanded', String(open));
		control.dataset.focusKey = `group/${this.options.roundIndex}/${group}`;

		if (focus === group) {
			control.focus();
		}
	}

	private renderStage(list: HTMLElement, stage: LaneStage): void {
		const view = this.steps.get(stage)!;
		const active = this.options.activeStage === stage && !this.options.closed;
		const step = append(list, $(`.ap-td-step.${view.state}${active ? '.active' : ''}`));
		const control = button(step, '.ap-td-step-button', '', this.renderStore, () => this.options.onSelectStage(stage, active));
		const count = this.options.many && view.mixed ? localize('actionPlatform.mc.stepCount', "{0}/{1}", view.done, view.total) : '';
		const details = [
			stepStateLabel(view.state),
			this.options.many ? localize('actionPlatform.mc.stepApps', "{0} of {1} apps completed", view.done, view.total) : undefined,
			view.duration !== undefined ? localize('actionPlatform.mc.stepDuration', "Took {0}", formatElapsed(view.duration)) : undefined,
			view.at !== undefined ? fromNow(view.at, true, true) : undefined,
		].filter(Boolean);

		step.setAttribute('role', 'listitem');
		this.renderDot(control, view.state);
		append(step, $('span.ap-td-step-line'));
		append(control, $('span.ap-td-step-name')).textContent = stageLabel(stage);

		if (count) {
			append(control, $('span.ap-td-step-count')).textContent = count;
		}

		control.title = `${stageLabel(stage)}: ${details.join(' · ')}`;
		control.setAttribute('aria-label', control.title);
		control.setAttribute('aria-pressed', String(active));
		control.dataset.focusKey = `step/${this.options.roundIndex}/${stage}`;
	}

	private renderPlanStep(list: HTMLElement, view: IPlanStepView): void {
		const step = view.step;
		const custom = step.kind === 'custom';
		const label = !custom && step.stage ? stageLabel(step.stage) : step.title;
		const active = custom ? this.options.activeStepId === step.id : this.options.activeStage === step.stage && !this.options.closed;
		const element = append(list, $(`.ap-td-step.${view.state}${active ? '.active' : ''}${custom ? '.custom' : ''}`));
		const control = button(element, '.ap-td-step-button', '', this.renderStore, () => {
			if (custom) {
				this.options.onSelectStep?.(step.id, active);
			} else if (step.stage) {
				this.options.onSelectStage(step.stage, active);
			}
		});
		const count = this.options.many && view.mixed ? localize('actionPlatform.mc.stepCount', "{0}/{1}", view.done, view.total) : '';
		const tool = custom ? stepTool(step.tool) : undefined;
		const details = [
			stepStateLabel(view.state),
			custom ? localize('actionPlatform.mc.stepToolEffect', "{0}, {1}", tool?.label ?? step.tool ?? '', effectLabel(step.effect)) : undefined,
			this.options.many ? localize('actionPlatform.mc.stepApps', "{0} of {1} apps completed", view.done, view.total) : undefined,
			view.duration !== undefined ? localize('actionPlatform.mc.stepDuration', "Took {0}", formatElapsed(view.duration)) : undefined,
			view.at !== undefined ? fromNow(view.at, true, true) : undefined,
		].filter(Boolean);

		element.setAttribute('role', 'listitem');
		this.renderDot(control, view.state);
		append(element, $('span.ap-td-step-line'));
		append(control, $('span.ap-td-step-name')).textContent = label;

		if (custom) {
			append(control, $(`span.ap-td-step-effect.${step.effect}`)).textContent = effectLabel(step.effect);
		}

		if (count) {
			append(control, $('span.ap-td-step-count')).textContent = count;
		}

		control.title = `${label}: ${details.join(' \u00b7 ')}`;
		control.setAttribute('aria-label', control.title);
		control.setAttribute('aria-pressed', String(active));
		control.dataset.focusKey = `step/${this.options.roundIndex}/${step.id}`;
	}

	private renderDot(control: HTMLElement, state: StepState): void {
		const dot = append(control, $('span.ap-td-step-dot'));
		const icon = stepIcon(state);

		if (icon) {
			dot.appendChild(renderIcon(icon));
		}
	}
}
