/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformRoutines.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType, getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { disposableTimeout, RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { AUTONOMY_LEVELS, AutonomyLevel } from '../common/actionPlatformAutonomy.js';
import { parseEmailRecipients } from '../common/actionPlatformPlanHint.js';
import { cronFromSpec, DEFAULT_MAX_TASKS, DEFAULT_POWERS, effectivePowers, IAppChoice, IRoutine, IRoutineFixedStep, IRoutinePowers, IRoutineRun, IScheduleSpec, nextCronRun, parseCron, routineProblems, RoutinePlanMode, RoutineProblem, routineStatus, RoutineSkill, routineTasks, SCHEDULE_FREQUENCIES, ScheduleFrequency, specFromCron } from '../common/actionPlatformRoutines.js';
import { ITask } from '../common/actionPlatformTasks.js';
import { ActionPlatformTaskInput } from './actionPlatformMissionControlEditor.js';
import { button } from './actionPlatformMissionControlParts.js';
import { missingAppId, renderAppsPicker } from './actionPlatformRoutineApps.js';
import { renderPlanPanel, renderRunPlans } from './actionPlatformRoutinePlan.js';
import { displayState, nextRunSentence, scheduleLabel, statusLabel, summaryLine } from './actionPlatformRoutineParts.js';
import { IActionPlatformRoutineRunner } from './actionPlatformRoutineRunner.js';
import { renderSkillsSection, SkillsUiState } from './actionPlatformRoutineSkills.js';
import { IActionPlatformRoutines } from './actionPlatformRoutinesService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';

const RUNS_PER_PAGE = 5;
const FORM_ORDER: readonly RoutineProblem[] = ['name', 'prompt', 'apps', 'skill', 'cron'];

export const ACTION_PLATFORM_OPEN_ROUTINE_COMMAND = 'actionPlatform.routines.open';

const routineIcon = registerIcon('action-platform-routine-icon', Codicon.history, localize('actionPlatform.routineIcon', "Icon of the Action Platform Routine page."));

interface IDraft {
	id: string | undefined;
	name: string;
	prompt: string;
	cron: string;
	appKeys: string[];
	skills: RoutineSkill[];
	autonomy: AutonomyLevel;
	powers: IRoutinePowers;
	maxTasks: number;
	skipIfActive: boolean;
	planMode: RoutinePlanMode;
	fixedSteps: IRoutineFixedStep[];
	emailText: string;
}

/**
 * Input of the page of one routine, or of the form that creates one.
 */
export class ActionPlatformRoutineInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformRoutine';

	readonly resource = undefined;

	startEditing = false;

	constructor(readonly routineId: string, private name = '', startEditing = false) {
		super();
		this.startEditing = startEditing;
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformRoutineInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || (other instanceof ActionPlatformRoutineInput && other.routineId === this.routineId);
	}

	override getName(): string {
		return this.routineId === 'new' ? localize('actionPlatform.routine.newTab', "New Routine") : localize('actionPlatform.routine.tabName', "Routine · {0}", this.name || this.routineId);
	}

	override getIcon(): ThemeIcon {
		return routineIcon;
	}
}

function emptyDraft(): IDraft {
	return { id: undefined, name: '', prompt: '', cron: '0 2 * * *', appKeys: [], skills: [], autonomy: 'safe', powers: DEFAULT_POWERS, maxTasks: DEFAULT_MAX_TASKS, skipIfActive: true, planMode: 'auto', fixedSteps: [], emailText: '' };
}

function draftOf(routine: IRoutine): IDraft {
	return { id: routine.id, name: routine.name, prompt: routine.prompt, cron: routine.cron, appKeys: [...routine.appKeys], skills: [...routine.skills], autonomy: routine.autonomy, powers: routine.powers, maxTasks: routine.maxTasks, skipIfActive: routine.skipIfActive, planMode: routine.planMode ?? 'fixed', fixedSteps: (routine.fixedSteps ?? []).map(step => ({ ...step })), emailText: (routine.emailRecipients ?? []).join('\n') };
}

function autonomyHint(level: AutonomyLevel): string {
	switch (level) {
		case 'ask': return localize('actionPlatform.routine.autonomyAsk', "Approves before every push, release and merge.");
		case 'safe': return localize('actionPlatform.routine.autonomySafe', "Works alone up to the pull request. Asks before merge and prod release.");
		default: return localize('actionPlatform.routine.autonomyFull', "Delivers to production with no approval. Use on trusted apps only.");
	}
}

function autonomyLabel(level: AutonomyLevel): string {
	return level === 'ask' ? localize('actionPlatform.routine.levelAsk', "Ask") : level === 'safe' ? localize('actionPlatform.routine.levelSafe', "Safe") : localize('actionPlatform.routine.levelFull', "Full");
}

function codiconClass(icon: ThemeIcon): string {
	return `.${ThemeIcon.asClassName(icon).split(' ').join('.')}`;
}

function outcomeLabel(outcome: string): string {
	switch (outcome) {
		case 'queued': return localize('actionPlatform.routine.outcomeQueued', "Queued");
		case 'skipped': return localize('actionPlatform.routine.outcomeSkipped', "Skipped");
		case 'failed': return localize('actionPlatform.routine.outcomeFailed', "Failed");
		default: return outcome;
	}
}

function findFocusTarget(parent: Element, key: string): HTMLElement | undefined {
	for (const child of parent.children) {
		if (isHTMLElement(child) && child.dataset.focus === key) {
			return child;
		}

		const nested = findFocusTarget(child, key);

		if (nested) {
			return nested;
		}
	}

	return undefined;
}

function timeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export class ActionPlatformRoutineEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformRoutine';

	private root: HTMLElement | undefined;
	private routineId = 'new';
	private editing = false;
	private draft: IDraft = emptyDraft();
	private snapshot = '';
	private attempted = false;
	private freqOverride: ScheduleFrequency | undefined;
	private skillsUi = new SkillsUiState();
	private cronOpen = false;
	private saving = false;
	private scroller: HTMLElement | undefined;
	private notice: string | undefined;
	private runPage = 0;
	private pendingFocus: string | undefined;
	private readonly expandedRuns = new Set<number>();
	private readonly errorEls = new Map<RoutineProblem, HTMLElement>();
	private readonly markEls = new Map<RoutineProblem, HTMLElement[]>();
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly renderScheduler = this._register(new RunOnceScheduler(() => this.render(), 100));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IActionPlatformRoutines private readonly routines: IActionPlatformRoutines,
		@IActionPlatformRoutineRunner private readonly runner: IActionPlatformRoutineRunner,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IEditorService private readonly editorService: IEditorService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
	) {
		super(ActionPlatformRoutineEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.ap-rt.ap-rt-page'));
		this._register(this.routines.onDidChange(() => this.refreshFromService()));
		this._register(this.tasks.onDidChangeTasks(() => this.refreshFromService()));
	}

	override async setInput(input: ActionPlatformRoutineInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);

		await Promise.all([this.routines.ready, this.tasks.ready]);

		if (this.routineId !== input.routineId || this.routineId === 'new') {
			this.routineId = input.routineId;
			this.notice = undefined;
			this.runPage = 0;
			this.expandedRuns.clear();

			if (input.routineId === 'new') {
				this.startEditing(emptyDraft());
			} else {
				this.editing = false;
			}
		}

		const existing = input.routineId === 'new' ? undefined : this.routines.get(input.routineId);

		if (input.startEditing && existing) {
			input.startEditing = false;
			this.startEditing(draftOf(existing));
		}

		this.render();
	}

	override clearInput(): void {
		this.renderStore.clear();
		super.clearInput();
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
		}
	}

	private refreshFromService(): void {
		if (!this.editing) {
			this.renderScheduler.schedule();
		}
	}

	private async run(action: () => Promise<unknown>): Promise<void> {
		try {
			await action();
		} catch (err) {
			this.notificationService.error(toErrorMessage(err));
		}
	}

	private render(): void {
		const root = this.root;

		if (!root) {
			return;
		}

		const store = new DisposableStore();
		const scroll = this.editing ? this.scroller?.scrollTop ?? 0 : root.scrollTop;
		const active = getActiveElement();
		const focusKey = isHTMLElement(active) && root.contains(active) ? active.dataset.focus : undefined;

		this.renderStore.value = store;
		clearNode(root);

		const routine = this.routineId === 'new' ? undefined : this.routines.get(this.routineId);

		if (this.routineId !== 'new' && !routine) {
			append(root, $('.ap-rt-empty')).textContent = localize('actionPlatform.routine.missing', "This routine no longer exists.");

			return;
		}

		if (this.editing) {
			this.renderForm(append(root, $('.ap-rt-form')), store, routine);
		} else if (routine) {
			this.renderDetail(append(root, $('.ap-rt-detail')), store, routine);
		}

		root.scrollTop = this.editing ? 0 : scroll;

		if (this.editing && this.scroller) {
			this.scroller.scrollTop = scroll;
		}

		const wanted = this.pendingFocus ?? focusKey;

		this.pendingFocus = undefined;

		if (wanted) {
			const target = findFocusTarget(root, wanted);

			target?.focus({ preventScroll: true });

			if (target && wanted !== focusKey) {
				target.scrollIntoView({ block: 'center' });
			}
		}
	}

	private actionButton(parent: HTMLElement, classes: string, icon: ThemeIcon, label: string, store: DisposableStore, run: () => unknown): HTMLButtonElement {
		const element = button(parent, classes, '', store, run);

		append(element, $(`span${ThemeIcon.asCSSSelector(icon)}`)).setAttribute('aria-hidden', 'true');
		append(element, $('span.ap-rt-btn-label')).textContent = label;

		return element;
	}

	private renderDetail(page: HTMLElement, store: DisposableStore, routine: IRoutine): void {
		const status = routineStatus(routine, this.tasks.tasks);
		const state = displayState(routine, status);
		const own = routineTasks(this.tasks.tasks, routine.id);
		const head = append(page, $('.ap-rt-head'));
		const title = append(head, $('.ap-rt-title'));

		append(title, $(`span.ap-rt-dot.${state}`));
		append(title, $('h1')).textContent = routine.name;
		append(head, $('.ap-rt-sub')).textContent = summaryLine(statusLabel(state), scheduleLabel(routine.cron), nextRunSentence(routine, status));

		const actions = append(head, $('.ap-rt-actions'));

		this.actionButton(actions, '.ap-rt-btn.primary', Codicon.play, localize('actionPlatform.routine.runNow', "Run Now"), store, () => this.run(async () => {
			const result = await this.runner.run(routine.id, true);

			this.notice = result.detail;
			this.render();
		}));
		this.actionButton(actions, '.ap-rt-btn', routine.active ? Codicon.debugPause : Codicon.play, routine.active ? localize('actionPlatform.routine.pause', "Pause") : localize('actionPlatform.routine.resume', "Resume"), store, () => this.run(() => this.routines.update(routine.id, current => ({ ...current, active: !current.active }))));
		this.actionButton(actions, '.ap-rt-btn', Codicon.edit, localize('actionPlatform.routine.edit', "Edit"), store, () => {
			this.startEditing(draftOf(routine));
			this.render();
		});

		const more = button(actions, `.ap-rt-btn.icon${codiconClass(Codicon.ellipsis)}`, '', store, () => this.showOverflow(more, routine));

		more.title = localize('actionPlatform.routine.moreActions', "More Actions");
		more.setAttribute('aria-label', more.title);
		more.setAttribute('aria-haspopup', 'menu');

		if (this.notice) {
			const notice = append(page, $('.ap-rt-notice'));

			notice.textContent = this.notice;
			notice.setAttribute('role', 'status');
		}

		const metrics = append(page, $('.ap-rt-metrics'));
		const outcomes = (outcome: string) => routine.runs.filter(run => run.outcome === outcome).length;

		for (const [icon, label, value] of [
			[Codicon.play, localize('actionPlatform.routine.tileRuns', "Runs"), routine.runs.length],
			[Codicon.checklist, localize('actionPlatform.routine.tileTasks', "Tasks"), own.length],
			[Codicon.circleSlash, localize('actionPlatform.routine.tileSkipped', "Skipped"), outcomes('skipped')],
			[Codicon.error, localize('actionPlatform.routine.tileFailed', "Failed"), outcomes('failed')],
		] as const) {
			const metric = append(metrics, $('.ap-rt-metric'));

			append(metric, $(`span.ap-rt-metric-icon${ThemeIcon.asCSSSelector(icon)}`)).setAttribute('aria-hidden', 'true');

			const text = append(metric, $('.ap-rt-metric-text'));

			append(text, $('.ap-rt-metric-label')).textContent = label;
			append(text, $('.ap-rt-metric-value')).textContent = String(value);
		}

		const columns = append(page, $('.ap-rt-columns'));
		const left = append(columns, $('.ap-rt-col'));
		const prompt = append(left, $('.ap-rt-card'));

		this.cardTitle(prompt, Codicon.comment, localize('actionPlatform.routine.prompt', "Prompt"));
		append(prompt, $('.ap-rt-prompt')).textContent = routine.prompt || localize('actionPlatform.routine.promptFromSkills', "The skills define what to do.");

		this.renderConfiguration(append(left, $('.ap-rt-card')), store, routine);
		this.renderRuns(append(append(columns, $('.ap-rt-col')), $('.ap-rt-card')), store, routine);
	}

	private cardTitle(parent: HTMLElement, icon: ThemeIcon, text: string): HTMLElement {
		const head = append(parent, $('.ap-rt-card-head'));

		append(head, $(`span.ap-rt-card-icon${ThemeIcon.asCSSSelector(icon)}`)).setAttribute('aria-hidden', 'true');
		append(head, $('h2.ap-rt-card-title')).textContent = text;

		return head;
	}

	private showOverflow(anchor: HTMLElement, routine: IRoutine): void {
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => [
				toAction({ id: 'actionPlatform.routine.duplicate', label: localize('actionPlatform.routine.duplicate', "Duplicate"), run: () => this.run(async () => {
					const copy = await this.routines.duplicate(routine.id);

					this.notice = localize('actionPlatform.routine.duplicated', "Created {0}.", copy.name);
					this.render();
				}) }),
				toAction({ id: 'actionPlatform.routine.copyId', label: localize('actionPlatform.routine.copyRoutineId', "Copy Routine ID"), run: () => this.clipboardService.writeText(routine.id) }),
				toAction({ id: 'actionPlatform.routine.archive', label: localize('actionPlatform.routine.archive', "Archive"), run: () => this.run(async () => {
					const { confirmed } = await this.dialogService.confirm({ message: localize('actionPlatform.routine.archiveConfirm', "Archive {0}?", routine.name), detail: localize('actionPlatform.routine.archiveDetail', "It stops running. Its tasks stay in Tasks."), primaryButton: localize('actionPlatform.routine.archiveButton', "Archive") });

					if (confirmed) {
						await this.routines.archive(routine.id);
						await this.group.closeEditor(this.input ?? undefined);
					}
				}) }),
			],
			onHide: () => anchor.focus(),
		});
	}

	private renderConfiguration(card: HTMLElement, store: DisposableStore, routine: IRoutine): void {
		this.cardTitle(card, Codicon.settingsGear, localize('actionPlatform.routine.configuration', "Configuration"));

		const row = (label: string) => {
			const entry = append(card, $('.ap-rt-kv'));

			append(entry, $('span.ap-rt-k')).textContent = label;

			return append(entry, $('.ap-rt-v'));
		};
		const apps = row(localize('actionPlatform.routine.apps', "Apps"));

		for (const key of routine.appKeys) {
			const app = this.workspaces.apps().find(candidate => candidate.key === key);
			const line = append(apps, $(`.ap-rt-app${app ? '' : '.missing'}`));

			append(line, $(`span${ThemeIcon.asCSSSelector(app ? Codicon.repo : Codicon.warning)}`)).setAttribute('aria-hidden', 'true');
			append(line, $('span.ap-rt-app-name')).textContent = app ? app.app.name : localize('actionPlatform.routine.appUnavailableDetail', "Unavailable app {0}", missingAppId(key));

			if (app) {
				append(line, $('span.ap-rt-app-project')).textContent = app.project.name;
			}

			const copy = button(line, `.ap-rt-icon-btn${codiconClass(Codicon.copy)}`, '', store, () => {
				this.clipboardService.writeText(key);
				copy.className = `ap-rt-icon-btn ${ThemeIcon.asClassName(Codicon.check)}`;
				disposableTimeout(() => copy.className = `ap-rt-icon-btn ${ThemeIcon.asClassName(Codicon.copy)}`, 1500, store);
			});

			copy.title = localize('actionPlatform.routine.copyAppId', "Copy App ID");
			copy.setAttribute('aria-label', localize('actionPlatform.routine.copyAppIdNamed', "Copy ID of {0}", app ? app.app.name : missingAppId(key)));
		}

		const schedule = row(localize('actionPlatform.routine.schedule', "Schedule"));

		schedule.textContent = summaryLine(scheduleLabel(routine.cron), timeZone());

		const skills = row(localize('actionPlatform.routine.skills', "Skills"));

		if (!routine.skills.length) {
			skills.textContent = localize('actionPlatform.routine.noSkills', "None");
		}

		for (const skill of routine.skills) {
			append(skills, $('span.ap-rt-tag')).textContent = skill.name;
		}

		const autonomy = row(localize('actionPlatform.routine.autonomy', "Autonomy"));

		append(autonomy, $('.ap-rt-strong')).textContent = autonomyLabel(routine.autonomy);

		const may = effectivePowers(routine.powers, routine.autonomy);
		const allowed = [
			may.issues ? localize('actionPlatform.routine.mayIssues', "Create issues") : '',
			may.fix ? localize('actionPlatform.routine.mayFix', "Implement fixes in a worktree") : '',
			may.pullRequest ? localize('actionPlatform.routine.mayPr', "Open pull requests") : '',
			may.ship ? localize('actionPlatform.routine.mayShip', "Merge and release") : '',
			may.email ? localize('actionPlatform.routine.mayEmail', "Send email") : '',
		].filter(Boolean);

		append(autonomy, $('.ap-rt-muted')).textContent = allowed.length ? allowed.join(', ') : localize('actionPlatform.routine.readOnly', "Reads and reports only.");

		if (routine.autonomy === 'full') {
			const warning = append(autonomy, $('.ap-rt-line.warn'));

			append(warning, $(`span${ThemeIcon.asCSSSelector(Codicon.warning)}`)).setAttribute('aria-hidden', 'true');
			append(warning, $('span')).textContent = may.ship ? localize('actionPlatform.routine.fullShipWarning', "Merges and releases to production without asking. Use on trusted apps only.") : localize('actionPlatform.routine.fullNoShipWarning', "Full autonomy, with merge and release turned off.");
		}

		const plan = row(localize('actionPlatform.routine.plan', "Plan"));

		plan.textContent = summaryLine(
			routine.planMode === 'auto' ? localize('actionPlatform.routine.planAutoValue', "The agent plans each run") : localize('actionPlatform.routine.planFixedValue', "Fixed pipeline"),
			routine.fixedSteps?.length ? localize('actionPlatform.routine.fixedStepsValue', "{0} fixed steps", routine.fixedSteps.length) : undefined,
			routine.emailRecipients?.length ? localize('actionPlatform.routine.recipientsValue', "{0} email recipients", routine.emailRecipients.length) : undefined,
		);

		row(localize('actionPlatform.routine.limits', "Limits")).textContent = summaryLine(localize('actionPlatform.routine.maxTasksValue', "Max {0} tasks per run", routine.maxTasks), routine.skipIfActive ? localize('actionPlatform.routine.skipActive', "Skip if the last run is active") : undefined);
	}

	private renderRuns(card: HTMLElement, store: DisposableStore, routine: IRoutine): void {
		this.cardTitle(card, Codicon.history, localize('actionPlatform.routine.recent', "Recent runs"));

		if (!routine.runs.length) {
			append(card, $('.ap-rt-empty')).textContent = localize('actionPlatform.routine.noRuns', "No runs yet. Use Run Now to try it.");

			return;
		}

		const ordered = [...routine.runs].reverse();
		const pages = Math.ceil(ordered.length / RUNS_PER_PAGE);

		this.runPage = Math.min(this.runPage, pages - 1);

		const first = this.runPage * RUNS_PER_PAGE;
		const visible = ordered.slice(first, first + RUNS_PER_PAGE);
		const timeline = append(card, $('.ap-rt-timeline'));

		for (const run of visible) {
			this.renderRun(append(timeline, $('.ap-rt-run')), store, run);
		}

		if (pages > 1) {
			const pager = append(card, $('.ap-rt-pager'));
			const prev = button(pager, '.ap-rt-btn.small', localize('actionPlatform.routine.prevRuns', "Previous"), store, () => this.goToRunPage(this.runPage - 1));

			append(pager, $('span.ap-rt-pager-label')).textContent = localize('actionPlatform.routine.runRange', "{0}-{1} of {2}", first + 1, first + visible.length, ordered.length);

			const next = button(pager, '.ap-rt-btn.small', localize('actionPlatform.routine.nextRuns', "Next"), store, () => this.goToRunPage(this.runPage + 1));

			prev.disabled = this.runPage === 0;
			next.disabled = this.runPage >= pages - 1;
		}
	}

	private renderRun(row: HTMLElement, store: DisposableStore, run: IRoutineRun): void {
		const body = append(row, $('.ap-rt-run-body'));
		const top = append(body, $('.ap-rt-run-top'));
		const when = append(top, $('span.ap-rt-run-meta'));
		const detailed = run.outcome !== 'queued' && !!run.detail;

		append(row, $(`span.ap-rt-dot.${run.outcome === 'queued' ? 'active' : run.outcome === 'failed' ? 'failed' : 'paused'}`));
		row.insertBefore(row.lastElementChild!, body);
		when.textContent = new Date(run.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
		when.title = timeZone();
		row.classList.add(run.outcome);

		const heading = append(body, $('.ap-rt-run-title'));

		append(heading, $(`span.ap-rt-run-outcome.${run.outcome}`)).textContent = outcomeLabel(run.outcome);

		if (run.taskIds.length) {
			append(heading, $('span.ap-rt-run-count')).textContent = localize('actionPlatform.routine.runTasks', "{0} tasks", run.taskIds.length);
		}

		if (!detailed) {
			append(body, $('.ap-rt-run-detail')).textContent = run.detail;
		} else {
			const detail = append(body, $('.ap-rt-run-detail'));
			const open = this.expandedRuns.has(run.at);
			const toggle = button(body, `.ap-rt-disclosure.small${codiconClass(open ? Codicon.chevronDown : Codicon.chevronRight)}`, localize('actionPlatform.routine.runDetails', "Details"), store, () => {
				const expanded = !this.expandedRuns.has(run.at);

				if (expanded) {
					this.expandedRuns.add(run.at);
				} else {
					this.expandedRuns.delete(run.at);
				}

				detail.hidden = !expanded;
				toggle.className = `ap-rt-disclosure small ${ThemeIcon.asClassName(expanded ? Codicon.chevronDown : Codicon.chevronRight)}`;
				toggle.setAttribute('aria-expanded', String(expanded));
			});

			detail.textContent = run.detail;
			detail.hidden = !open;
			toggle.setAttribute('aria-expanded', String(open));
			body.insertBefore(toggle, detail);
		}

		if (run.taskIds.length) {
			const links = append(body, $('.ap-rt-run-tasks'));

			for (const taskId of run.taskIds) {
				const chip = this.actionButton(links, '.ap-rt-task-chip', Codicon.linkExternal, localize('actionPlatform.routine.openTaskLabel', "Open {0}", taskId), store, () => this.editorService.openEditor(new ActionPlatformTaskInput(taskId, this.tasks.get(taskId)?.title), { pinned: true }));

				chip.title = localize('actionPlatform.routine.openTask', "Open {0}", taskId);
			}

			renderRunPlans(body, run.taskIds.map(taskId => this.tasks.get(taskId)).filter((task): task is ITask => !!task?.plan?.length));
		}
	}

	private goToRunPage(page: number): void {
		this.runPage = Math.max(0, page);
		this.render();
	}

	private field(parent: HTMLElement, label: string): HTMLElement {
		const wrap = append(parent, $('label.ap-rt-field'));

		append(wrap, $('span.ap-rt-label')).textContent = label;

		return wrap;
	}

	private startEditing(draft: IDraft): void {
		this.draft = draft;
		this.snapshot = JSON.stringify(draft);
		this.editing = true;
		this.attempted = false;
		this.freqOverride = undefined;
		this.skillsUi = new SkillsUiState();
		this.cronOpen = false;
		this.saving = false;
	}

	private isDirty(): boolean {
		return JSON.stringify(this.draft) !== this.snapshot;
	}

	private async leaveForm(existing: IRoutine | undefined): Promise<void> {
		if (this.isDirty()) {
			const { confirmed } = await this.dialogService.confirm({ message: localize('actionPlatform.routine.discardConfirm', "Discard your changes?"), detail: localize('actionPlatform.routine.discardDetail', "The routine has changes that are not saved."), primaryButton: localize('actionPlatform.routine.discardButton', "Discard") });

			if (!confirmed) {
				return;
			}
		}

		if (existing) {
			this.editing = false;
			this.render();
		} else {
			await this.group.closeEditor(this.input ?? undefined);
		}
	}

	private fieldError(parent: HTMLElement, key: RoutineProblem, ...marks: HTMLElement[]): HTMLElement {
		const error = append(parent, $('.ap-rt-field-error'));

		error.setAttribute('role', 'alert');
		this.errorEls.set(key, error);
		this.markEls.set(key, marks);

		return error;
	}

	private refreshErrors(): void {
		const problems = this.attempted ? routineProblems(this.draft) : [];

		for (const [key, error] of this.errorEls) {
			const bad = problems.includes(key);

			error.textContent = bad ? this.problemText(key) : '';
			this.markEls.get(key)?.forEach(mark => mark.classList.toggle('invalid', bad));
		}
	}

	private sectionTitle(parent: HTMLElement, icon: ThemeIcon, text: string): HTMLElement {
		const head = append(parent, $('.ap-rt-section-head'));

		append(head, $(`span.ap-rt-section-icon${ThemeIcon.asCSSSelector(icon)}`)).setAttribute('aria-hidden', 'true');
		append(head, $('h2')).textContent = text;

		return head;
	}

	private renderForm(page: HTMLElement, store: DisposableStore, existing: IRoutine | undefined): void {
		const draft = this.draft;
		const scroll = this.scroller = append(page, $('.ap-rt-scroll'));
		const head = append(scroll, $('.ap-rt-form-head'));

		this.errorEls.clear();
		this.markEls.clear();
		append(head, $('h1')).textContent = existing ? localize('actionPlatform.routine.editTitle', "Edit Routine") : localize('actionPlatform.routine.newTitle', "New Routine");
		append(head, $('.ap-rt-sub')).textContent = localize('actionPlatform.routine.subtitle', "Schedule an agent to work across your apps.");

		const grid = append(scroll, $('.ap-rt-grid'));
		const main = append(grid, $('.ap-rt-main'));
		const side = append(grid, $('.ap-rt-aside'));
		const nameField = this.field(main, localize('actionPlatform.routine.name', "Name"));
		const name = append(nameField, $('input')) as HTMLInputElement;

		name.value = draft.name;
		name.dataset.focus = 'name';
		name.placeholder = localize('actionPlatform.routine.namePlaceholder', "Nightly dependency review");
		store.add(addDisposableListener(name, EventType.INPUT, () => {
			draft.name = name.value;
			this.refreshErrors();
		}));
		this.fieldError(nameField, 'name', name);

		this.renderPrompt(main, store);

		const choices: IAppChoice[] = this.workspaces.apps().map(app => ({ key: app.key, project: app.project.name, app: app.app.name }));
		const apps = renderAppsPicker(main, store, choices, draft, () => this.refreshErrors());

		this.fieldError(apps.section, 'apps', ...(apps.searchBox ? [apps.searchBox] : []));

		const skills = renderSkillsSection(main, store, this.routines, draft, this.skillsUi, () => this.refreshErrors(), action => this.run(action));

		this.errorEls.set('skill', skills.error);
		this.markEls.set('skill', []);
		this.renderSchedule(side, store);
		this.renderAutonomy(side, store);
		this.renderPermissions(side, store);
		renderPlanPanel(side, store, draft, focus => {
			this.pendingFocus = focus;
			this.render();
		});
		this.renderLimits(side, store);
		append(scroll, $('.ap-rt-scroll-end'));

		const footer = append(page, $('.ap-rt-footer'));
		const left = append(footer, $('.ap-rt-footer-side'));
		const right = append(footer, $('.ap-rt-footer-side'));
		const buttons: HTMLButtonElement[] = [];
		const save = (active: boolean, trigger: HTMLButtonElement) => this.run(async () => {
			if (this.saving) {
				return;
			}

			this.attempted = true;

			const problems = routineProblems(draft);

			if (problems.length) {
				this.refreshErrors();

				const first = FORM_ORDER.find(key => problems.includes(key));

				if (first === 'skill') {
					this.skillsUi.open = true;
				} else if (first === 'cron') {
					this.cronOpen = true;
				}

				this.pendingFocus = first;
				this.render();

				return;
			}

			this.saving = true;
			buttons.forEach(entry => entry.disabled = true);
			trigger.classList.add('busy');
			trigger.setAttribute('aria-busy', 'true');

			const fields = { name: draft.name.trim(), prompt: draft.prompt, cron: draft.cron.trim(), appKeys: draft.appKeys, skills: draft.skills, autonomy: draft.autonomy, powers: effectivePowers(draft.powers, draft.autonomy), maxTasks: draft.maxTasks, skipIfActive: draft.skipIfActive, planMode: draft.planMode, fixedSteps: draft.fixedSteps, emailRecipients: parseEmailRecipients(draft.emailText) };

			try {
				const saved = existing
					? await this.routines.update(existing.id, current => ({ ...current, ...fields }))
					: await this.routines.create({ ...fields, active });

				this.snapshot = JSON.stringify(draft);
				this.editing = false;
				this.routineId = saved.id;
				await this.editorService.openEditor(new ActionPlatformRoutineInput(saved.id, saved.name), { pinned: true });

				if (!existing) {
					await this.group.closeEditor(this.input ?? undefined);
				}
			} finally {
				this.saving = false;
				buttons.forEach(entry => entry.disabled = false);
				trigger.classList.remove('busy');
				trigger.removeAttribute('aria-busy');
			}
		});

		button(left, '.ap-rt-btn.tertiary', localize('actionPlatform.routine.cancel', "Cancel"), store, () => this.leaveForm(existing));

		if (existing) {
			const saveButton = button(right, '.ap-rt-btn.primary', localize('actionPlatform.routine.save', "Save"), store, () => save(existing.active, saveButton));

			buttons.push(saveButton);
		} else {
			const paused = button(right, '.ap-rt-btn', localize('actionPlatform.routine.createPaused', "Create as Paused"), store, () => save(false, paused));
			const activate = button(right, '.ap-rt-btn.primary', localize('actionPlatform.routine.createActivate', "Create and Activate"), store, () => save(true, activate));

			buttons.push(paused, activate);
		}

		buttons.forEach(entry => entry.disabled = this.saving);
		this.refreshErrors();
	}

	private problemText(problem: RoutineProblem): string {
		switch (problem) {
			case 'name': return localize('actionPlatform.routine.errName', "Give the routine a name.");
			case 'prompt': return localize('actionPlatform.routine.errPrompt', "Write a prompt or add a skill.");
			case 'cron': return localize('actionPlatform.routine.errCron', "The schedule is not a valid five-field cron expression.");
			case 'apps': return localize('actionPlatform.routine.errApps', "Pick at least one app.");
			default: return localize('actionPlatform.routine.errSkill', "A skill needs a name without spaces and, when you wrote it, instructions.");
		}
	}

	private renderPrompt(parent: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const field = this.field(parent, localize('actionPlatform.routine.promptLabel', "Prompt"));
		const text = append(field, $('textarea')) as HTMLTextAreaElement;

		text.value = draft.prompt;
		text.rows = 3;
		text.dataset.focus = 'prompt';
		text.placeholder = localize('actionPlatform.routine.promptPlaceholder', "Describe what the agent should check, decide and do on each run.");
		store.add(addDisposableListener(text, EventType.INPUT, () => {
			draft.prompt = text.value;

			if (text.scrollHeight > text.clientHeight) {
				text.style.height = `${Math.min(360, text.scrollHeight + 2)}px`;
			}

			this.refreshErrors();
		}));
		this.fieldError(field, 'prompt', text);

		if (text.scrollHeight > text.clientHeight) {
			text.style.height = `${Math.min(360, text.scrollHeight + 2)}px`;
		}
	}

	private renderSchedule(parent: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(parent, $('.ap-rt-panel'));

		this.sectionTitle(section, Codicon.calendar, localize('actionPlatform.routine.schedule', "Schedule"));

		const base = specFromCron(draft.cron);
		const spec = (): IScheduleSpec => ({ ...base, frequency: this.freqOverride ?? base.frequency, cron: draft.cron });
		const apply = (change: Partial<IScheduleSpec>, focus: string) => {
			const next = { ...spec(), ...change };

			this.freqOverride = next.frequency;
			draft.cron = cronFromSpec(next);
			this.pendingFocus = focus;
			this.render();
		};
		const current = spec();
		const row = append(section, $('.ap-rt-schedule-row'));
		const frequency = append(row, $('select')) as HTMLSelectElement;
		const names: Record<ScheduleFrequency, string> = {
			hourly: localize('actionPlatform.routine.freqHourly', "Every hour"),
			daily: localize('actionPlatform.routine.freqDaily', "Daily"),
			weekdays: localize('actionPlatform.routine.freqWeekdays', "Weekdays"),
			weekly: localize('actionPlatform.routine.freqWeekly', "Weekly"),
			custom: localize('actionPlatform.routine.freqCustom', "Custom cron"),
		};

		frequency.dataset.focus = 'frequency';
		frequency.setAttribute('aria-label', localize('actionPlatform.routine.frequency', "Frequency"));

		for (const id of SCHEDULE_FREQUENCIES) {
			frequency.add(new Option(names[id], id));
		}

		frequency.value = current.frequency;
		store.add(addDisposableListener(frequency, EventType.CHANGE, () => apply({ frequency: frequency.value as ScheduleFrequency }, 'frequency')));

		const pad = (value: number) => String(value).padStart(2, '0');

		if (current.frequency === 'hourly') {
			const minute = append(row, $('input')) as HTMLInputElement;

			minute.type = 'number';
			minute.min = '0';
			minute.max = '59';
			minute.value = String(current.minute);
			minute.dataset.focus = 'minute';
			minute.title = localize('actionPlatform.routine.atMinute', "Minute of the hour");
			minute.setAttribute('aria-label', minute.title);
			store.add(addDisposableListener(minute, EventType.CHANGE, () => apply({ minute: Math.min(59, Math.max(0, Math.floor(Number(minute.value)) || 0)) }, 'minute')));
		} else if (current.frequency !== 'custom') {
			const time = append(row, $('input')) as HTMLInputElement;

			time.type = 'time';
			time.value = `${pad(current.hour)}:${pad(current.minute)}`;
			time.dataset.focus = 'time';
			time.setAttribute('aria-label', localize('actionPlatform.routine.time', "Time"));
			store.add(addDisposableListener(time, EventType.CHANGE, () => {
				const [hour, minute] = time.value.split(':').map(Number);

				if (Number.isFinite(hour) && Number.isFinite(minute)) {
					apply({ hour, minute }, 'time');
				}
			}));
		}

		if (current.frequency === 'weekly') {
			const day = append(section, $('select')) as HTMLSelectElement;
			const days = [localize('actionPlatform.routine.sunday', "Sunday"), localize('actionPlatform.routine.monday', "Monday"), localize('actionPlatform.routine.tuesday', "Tuesday"), localize('actionPlatform.routine.wednesday', "Wednesday"), localize('actionPlatform.routine.thursday', "Thursday"), localize('actionPlatform.routine.friday', "Friday"), localize('actionPlatform.routine.saturday', "Saturday")];

			day.dataset.focus = 'weekday';
			day.setAttribute('aria-label', localize('actionPlatform.routine.weekday', "Day of the week"));
			days.forEach((label, index) => day.add(new Option(label, String(index))));
			day.value = String(current.weekday);
			store.add(addDisposableListener(day, EventType.CHANGE, () => apply({ weekday: Number(day.value) }, 'weekday')));
		}

		const zone = append(section, $('.ap-rt-line'));

		append(zone, $(`span${ThemeIcon.asCSSSelector(Codicon.globe)}`)).setAttribute('aria-hidden', 'true');
		append(zone, $('span')).textContent = timeZone();

		const toggle = button(section, `.ap-rt-disclosure${codiconClass(this.cronOpen ? Codicon.chevronDown : Codicon.chevronRight)}`, localize('actionPlatform.routine.cronExpression', "Cron expression"), store, () => {
			this.cronOpen = !this.cronOpen;
			this.pendingFocus = 'cron-toggle';
			this.render();
		});

		toggle.dataset.focus = 'cron-toggle';
		toggle.setAttribute('aria-expanded', String(this.cronOpen));

		const next = $('.ap-rt-line');
		const update = () => {
			const at = parseCron(draft.cron) ? nextCronRun(draft.cron, Date.now()) : undefined;

			next.textContent = at === undefined ? localize('actionPlatform.routine.cronInvalid', "Not a valid cron expression: minute hour day month weekday.") : localize('actionPlatform.routine.nextRunAt', "Next run: {0}", new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
			next.classList.toggle('invalid', at === undefined);
		};

		let cron: HTMLInputElement | undefined;

		if (this.cronOpen) {
			cron = append(section, $('input.ap-rt-mono')) as HTMLInputElement;
			cron.value = draft.cron;
			cron.readOnly = current.frequency !== 'custom';
			cron.dataset.focus = 'cron';
			cron.setAttribute('aria-label', localize('actionPlatform.routine.cronLabel', "Cron expression"));
			store.add(addDisposableListener(cron, EventType.INPUT, () => {
				draft.cron = cron!.value;
				update();
				this.refreshErrors();
			}));
		}

		section.appendChild(next);
		update();
		this.fieldError(section, 'cron', ...(cron ? [cron] : []));

		const notice = append(section, $('.ap-rt-line.muted'));

		append(notice, $(`span${ThemeIcon.asCSSSelector(Codicon.info)}`)).setAttribute('aria-hidden', 'true');
		append(notice, $('span')).textContent = localize('actionPlatform.routine.localOnly', "Runs only while Action Studio is open.");
	}

	private renderAutonomy(parent: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(parent, $('.ap-rt-panel'));

		this.sectionTitle(section, Codicon.shield, localize('actionPlatform.routine.autonomyLabel', "Autonomy"));

		const group = append(section, $('.ap-rt-segmented'));
		const choose = (level: AutonomyLevel) => {
			draft.autonomy = level;
			draft.powers = effectivePowers(draft.powers, level);
			this.pendingFocus = `autonomy-${level}`;
			this.render();
		};

		group.setAttribute('role', 'radiogroup');
		group.setAttribute('aria-label', localize('actionPlatform.routine.autonomyLabel', "Autonomy"));
		store.add(addDisposableListener(group, EventType.KEY_DOWN, e => {
			if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') {
				return;
			}

			const index = AUTONOMY_LEVELS.indexOf(draft.autonomy);

			e.preventDefault();
			choose(AUTONOMY_LEVELS[(index + (e.key === 'ArrowRight' ? 1 : -1) + AUTONOMY_LEVELS.length) % AUTONOMY_LEVELS.length]);
		}));

		for (const level of AUTONOMY_LEVELS) {
			const option = button(group, `.ap-rt-segment${draft.autonomy === level ? '.selected' : ''}`, autonomyLabel(level), store, () => choose(level));

			option.dataset.focus = `autonomy-${level}`;
			option.tabIndex = draft.autonomy === level ? 0 : -1;
			option.setAttribute('role', 'radio');
			option.setAttribute('aria-checked', String(draft.autonomy === level));
		}

		append(section, $('.ap-rt-hint')).textContent = autonomyHint(draft.autonomy);

		if (draft.autonomy === 'full') {
			const warning = append(section, $('.ap-rt-line.warn'));

			append(warning, $(`span${ThemeIcon.asCSSSelector(Codicon.warning)}`)).setAttribute('aria-hidden', 'true');
			append(warning, $('span')).textContent = localize('actionPlatform.routine.fullWarning', "Full autonomy merges and releases to production without asking. Use it on trusted apps only.");
		}
	}

	private renderPermissions(parent: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(parent, $('.ap-rt-panel'));

		this.sectionTitle(section, Codicon.checklist, localize('actionPlatform.routine.permissions', "Permissions"));
		append(section, $('.ap-rt-label')).textContent = localize('actionPlatform.routine.mayLabel', "The agent may");

		const powers: readonly (readonly [keyof IRoutinePowers, string])[] = [
			['issues', localize('actionPlatform.routine.mayIssues', "Create issues")],
			['fix', localize('actionPlatform.routine.mayFix', "Implement fixes in a worktree")],
			['pullRequest', localize('actionPlatform.routine.mayPr', "Open pull requests")],
			['ship', localize('actionPlatform.routine.mayShip', "Merge and release")],
			['email', localize('actionPlatform.routine.mayEmail', "Send email")],
		];

		for (const [key, label] of powers) {
			const locked = key === 'ship' && draft.autonomy !== 'full';
			const row = append(section, $(`label.ap-rt-check${locked ? '.disabled' : ''}`));
			const box = append(row, $('input')) as HTMLInputElement;

			box.type = 'checkbox';
			box.checked = locked ? false : draft.powers[key] === true;
			box.disabled = locked;
			box.dataset.focus = `power-${key}`;
			store.add(addDisposableListener(box, EventType.CHANGE, () => {
				draft.powers = { ...draft.powers, [key]: box.checked };
				this.pendingFocus = `power-${key}`;
				this.render();
			}));
			append(row, $('span')).textContent = label;

			if (locked) {
				row.title = localize('actionPlatform.routine.requiresFull', "Requires Full autonomy.");
			}
		}
	}

	private renderLimits(parent: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(parent, $('.ap-rt-panel'));

		this.sectionTitle(section, Codicon.dashboard, localize('actionPlatform.routine.limits', "Limits"));

		const field = this.field(section, localize('actionPlatform.routine.maxTasks', "Max tasks per run"));
		const stepper = append(field, $('.ap-rt-stepper'));
		const max = append(stepper, $('input')) as HTMLInputElement;
		const set = (value: number) => {
			draft.maxTasks = Math.min(50, Math.max(1, Math.floor(value) || 1));
			max.value = String(draft.maxTasks);
		};

		max.type = 'number';
		max.min = '1';
		max.max = '50';
		max.value = String(draft.maxTasks);
		store.add(addDisposableListener(max, EventType.CHANGE, () => set(Number(max.value))));

		const minus = button(stepper, `.ap-rt-icon-btn${codiconClass(Codicon.remove)}`, '', store, () => set(draft.maxTasks - 1));
		const plus = button(stepper, `.ap-rt-icon-btn${codiconClass(Codicon.add)}`, '', store, () => set(draft.maxTasks + 1));

		minus.title = localize('actionPlatform.routine.decrease', "Decrease");
		minus.setAttribute('aria-label', minus.title);
		plus.title = localize('actionPlatform.routine.increase', "Increase");
		plus.setAttribute('aria-label', plus.title);

		const skip = append(section, $('label.ap-rt-check'));
		const box = append(skip, $('input')) as HTMLInputElement;

		box.type = 'checkbox';
		box.checked = draft.skipIfActive;
		skip.title = localize('actionPlatform.routine.skipTooltip', "Skip this execution if the previous run is still active.");
		store.add(addDisposableListener(box, EventType.CHANGE, () => draft.skipIfActive = box.checked));
		append(skip, $('span')).textContent = localize('actionPlatform.routine.skipOverlapping', "Skip overlapping runs");
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformRoutineEditor, ActionPlatformRoutineEditor.ID, localize('actionPlatform.routineEditor', "Action Platform Routine")),
	[new SyncDescriptor(ActionPlatformRoutineInput)]
);

class ActionPlatformRoutineInputSerializer implements IEditorSerializer {

	canSerialize(input: ActionPlatformRoutineInput): boolean {
		return input.routineId !== 'new';
	}

	serialize(input: ActionPlatformRoutineInput): string {
		return input.routineId;
	}

	deserialize(_instantiationService: unknown, value: string): ActionPlatformRoutineInput {
		return new ActionPlatformRoutineInput(value);
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformRoutineInput.ID, ActionPlatformRoutineInputSerializer);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ACTION_PLATFORM_OPEN_ROUTINE_COMMAND, title: localize2('actionPlatform.openRoutine', "Open Routine"), category: localize2('actionPlatform.category', "Action Platform"), f1: false });
	}

	async run(accessor: ServicesAccessor, id: string, edit?: boolean): Promise<void> {
		const routine = accessor.get(IActionPlatformRoutines).get(id);

		await accessor.get(IEditorService).openEditor(new ActionPlatformRoutineInput(id === 'new' ? 'new' : routine?.id ?? id, routine?.name, edit === true), { pinned: true });
	}
});
