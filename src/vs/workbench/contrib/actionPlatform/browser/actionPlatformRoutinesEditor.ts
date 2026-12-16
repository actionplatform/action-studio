/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformRoutines.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType, getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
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
import { cronFromSpec, DEFAULT_MAX_TASKS, DEFAULT_POWERS, effectivePowers, groupAppChoices, IAppChoice, IHubItem, IRoutine, IRoutinePowers, IScheduleSpec, nextCronRun, parseCron, routineStatus, RoutineSkill, routineTasks, SCHEDULE_FREQUENCIES, ScheduleFrequency, specFromCron, validateRoutine } from '../common/actionPlatformRoutines.js';
import { ActionPlatformTaskInput } from './actionPlatformMissionControlEditor.js';
import { button } from './actionPlatformMissionControlParts.js';
import { nextRunLabel, scheduleLabel, statusLabel } from './actionPlatformRoutineParts.js';
import { IActionPlatformRoutineRunner } from './actionPlatformRoutineRunner.js';
import { IActionPlatformRoutines, IInstalledSkill, ISavedSkill } from './actionPlatformRoutinesService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';

const RUNS_PER_PAGE = 5;

export const ACTION_PLATFORM_OPEN_ROUTINE_COMMAND = 'actionPlatform.routines.open';

const routineIcon = registerIcon('action-platform-routine-icon', Codicon.history, localize('actionPlatform.routineIcon', "Icon of the Action Platform Routine page."));

type SkillTab = 'library' | 'hub' | 'installed' | 'name' | 'write';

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
}

interface IWriteDraft {
	name: string;
	description: string;
	body: string;
	save: boolean;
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
	return { id: undefined, name: '', prompt: '', cron: '0 2 * * *', appKeys: [], skills: [], autonomy: 'safe', powers: DEFAULT_POWERS, maxTasks: DEFAULT_MAX_TASKS, skipIfActive: true };
}

function draftOf(routine: IRoutine): IDraft {
	return { id: routine.id, name: routine.name, prompt: routine.prompt, cron: routine.cron, appKeys: [...routine.appKeys], skills: [...routine.skills], autonomy: routine.autonomy, powers: routine.powers, maxTasks: routine.maxTasks, skipIfActive: routine.skipIfActive };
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

export class ActionPlatformRoutineEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformRoutine';

	private root: HTMLElement | undefined;
	private routineId = 'new';
	private editing = false;
	private draft: IDraft = emptyDraft();
	private snapshot = '';
	private attempted = false;
	private freqOverride: ScheduleFrequency | undefined;
	private skillsOpen = false;
	private cronOpen = false;
	private saving = false;
	private promptExpanded = false;
	private scroller: HTMLElement | undefined;
	private skillTab: SkillTab = 'library';
	private write: IWriteDraft = { name: '', description: '', body: '', save: true };
	private hubQuery = '';
	private hubItems: IHubItem[] | undefined;
	private hubBusy: string | undefined;
	private hubError: string | undefined;
	private installed: IInstalledSkill[] | undefined;
	private nameInput = '';
	private notice: string | undefined;
	private runPage = 0;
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
	) {
		super(ActionPlatformRoutineEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.ap-rt.ap-rt-page'));
		this._register(this.routines.onDidChange(() => this.renderScheduler.schedule()));
		this._register(this.tasks.onDidChangeTasks(() => this.renderScheduler.schedule()));
	}

	override async setInput(input: ActionPlatformRoutineInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);

		await Promise.all([this.routines.ready, this.tasks.ready]);

		if (this.routineId !== input.routineId || this.routineId === 'new') {
			this.routineId = input.routineId;
			this.notice = undefined;
			this.runPage = 0;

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

	private isTyping(): boolean {
		const active = getActiveElement();

		return !!this.root && isHTMLElement(active) && this.root.contains(active) && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.tagName === 'SELECT');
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

		if (!root || (this.editing && this.isTyping())) {
			return;
		}

		const store = new DisposableStore();
		const scroll = this.editing ? this.scroller?.scrollTop ?? 0 : root.scrollTop;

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
	}

	private renderDetail(page: HTMLElement, store: DisposableStore, routine: IRoutine): void {
		const status = routineStatus(routine, this.tasks.tasks);
		const own = routineTasks(this.tasks.tasks, routine.id);
		const head = append(page, $('.ap-rt-head'));
		const title = append(head, $('.ap-rt-title'));

		append(title, $(`span.ap-rt-dot.${status}`));
		append(title, $('h1')).textContent = routine.name;
		append(head, $('.ap-rt-sub')).textContent = `${statusLabel(status)} · ${scheduleLabel(routine.cron)} · ${localize('actionPlatform.routine.nextRun', "next run {0}", nextRunLabel(routine, status))}`;

		const actions = append(head, $('.ap-rt-actions'));

		button(actions, '.ap-rt-btn.primary', localize('actionPlatform.routine.runNow', "Run Now"), store, () => this.run(async () => {
			const result = await this.runner.run(routine.id, true);

			this.notice = result.detail;
			this.render();
		}));
		button(actions, '.ap-rt-btn', routine.active ? localize('actionPlatform.routine.pause', "Pause") : localize('actionPlatform.routine.resume', "Resume"), store, () => this.run(() => this.routines.update(routine.id, current => ({ ...current, active: !current.active }))));
		button(actions, '.ap-rt-btn', localize('actionPlatform.routine.edit', "Edit"), store, () => {
			this.startEditing(draftOf(routine));
			this.render();
		});
		button(actions, '.ap-rt-btn', localize('actionPlatform.routine.archive', "Archive"), store, () => this.run(async () => {
			const { confirmed } = await this.dialogService.confirm({ message: localize('actionPlatform.routine.archiveConfirm', "Archive {0}?", routine.name), detail: localize('actionPlatform.routine.archiveDetail', "It stops running. Its tasks stay in Tasks."), primaryButton: localize('actionPlatform.routine.archiveButton', "Archive") });

			if (confirmed) {
				await this.routines.archive(routine.id);
				await this.group.closeEditor(this.input ?? undefined);
			}
		}));

		if (this.notice) {
			const notice = append(page, $('.ap-rt-notice'));

			notice.textContent = this.notice;
			notice.setAttribute('role', 'status');
		}

		const tiles = append(page, $('.ap-rt-tiles'));
		const outcomes = (outcome: string) => routine.runs.filter(run => run.outcome === outcome).length;

		for (const [label, value] of [
			[localize('actionPlatform.routine.tileRuns', "Runs"), routine.runs.length],
			[localize('actionPlatform.routine.tileTasks', "Tasks"), own.length],
			[localize('actionPlatform.routine.tileSkipped', "Skipped"), outcomes('skipped')],
			[localize('actionPlatform.routine.tileFailed', "Failed"), outcomes('failed')],
		] as const) {
			const tile = append(tiles, $('.ap-rt-tile'));

			append(tile, $('.ap-rt-tile-label')).textContent = label;
			append(tile, $('.ap-rt-tile-value')).textContent = String(value);
		}

		const columns = append(page, $('.ap-rt-columns'));
		const left = append(columns, $('.ap-rt-col'));
		const prompt = append(left, $('.ap-rt-card'));

		append(prompt, $('.ap-rt-card-title')).textContent = localize('actionPlatform.routine.prompt', "Prompt");
		append(prompt, $('.ap-rt-prompt')).textContent = routine.prompt || localize('actionPlatform.routine.promptFromSkills', "The skills define what to do.");

		const setup = append(left, $('.ap-rt-card'));

		append(setup, $('.ap-rt-card-title')).textContent = localize('actionPlatform.routine.setup', "Setup");

		for (const [label, value] of [
			[localize('actionPlatform.routine.apps', "Apps"), routine.appKeys.map(key => this.appLabel(key)).join(', ')],
			[localize('actionPlatform.routine.skills', "Skills"), routine.skills.map(skill => skill.name).join(', ') || localize('actionPlatform.routine.noSkills', "None")],
			[localize('actionPlatform.routine.autonomy', "Autonomy"), `${autonomyLabel(routine.autonomy)}: ${autonomyHint(routine.autonomy)}`],
			[localize('actionPlatform.routine.limits', "Limits"), localize('actionPlatform.routine.limitsValue', "Max {0} tasks per run{1}", routine.maxTasks, routine.skipIfActive ? localize('actionPlatform.routine.skipActive', " · skip if the last run is active") : '')],
		]) {
			const row = append(setup, $('.ap-rt-kv'));

			append(row, $('span.ap-rt-k')).textContent = label;
			append(row, $('span.ap-rt-v')).textContent = value;
		}

		const history = append(columns, $('.ap-rt-col'));
		const runs = append(history, $('.ap-rt-card'));
		const runsHead = append(runs, $('.ap-rt-card-head'));

		append(runsHead, $('.ap-rt-card-title')).textContent = localize('actionPlatform.routine.recent', "Recent runs");

		if (!routine.runs.length) {
			append(runs, $('.ap-rt-empty')).textContent = localize('actionPlatform.routine.noRuns', "No runs yet. Use Run Now to try it.");

			return;
		}

		const ordered = [...routine.runs].reverse();
		const pages = Math.ceil(ordered.length / RUNS_PER_PAGE);

		this.runPage = Math.min(this.runPage, pages - 1);

		const first = this.runPage * RUNS_PER_PAGE;
		const visible = ordered.slice(first, first + RUNS_PER_PAGE);

		for (const run of visible) {
			const row = append(runs, $('.ap-rt-run'));
			const body = append(row, $('.ap-rt-run-body'));

			append(row, $(`span.ap-rt-dot.${run.outcome === 'queued' ? 'active' : run.outcome === 'failed' ? 'needs' : 'paused'}`));
			row.insertBefore(row.lastElementChild!, body);

			const top = append(body, $('.ap-rt-run-top'));

			append(top, $(`span.ap-rt-run-outcome.${run.outcome}`)).textContent = this.outcomeLabel(run.outcome);
			append(top, $('.ap-rt-run-meta')).textContent = new Date(run.at).toLocaleString();
			append(body, $('.ap-rt-run-title')).textContent = run.detail;

			if (run.taskIds.length) {
				const links = append(body, $('.ap-rt-run-tasks'));

				for (const taskId of run.taskIds) {
					button(links, '.ap-rt-task-chip', taskId, store, () => this.editorService.openEditor(new ActionPlatformTaskInput(taskId, this.tasks.get(taskId)?.title), { pinned: true })).title = localize('actionPlatform.routine.openTask', "Open {0}", taskId);
				}
			}
		}

		if (pages > 1) {
			const pager = append(runs, $('.ap-rt-pager'));
			const prev = button(pager, '.ap-rt-btn.small', localize('actionPlatform.routine.prevRuns', "Previous"), store, () => this.goToRunPage(this.runPage - 1));

			append(pager, $('span.ap-rt-pager-label')).textContent = localize('actionPlatform.routine.runRange', "{0}-{1} of {2}", first + 1, first + visible.length, ordered.length);

			const next = button(pager, '.ap-rt-btn.small', localize('actionPlatform.routine.nextRuns', "Next"), store, () => this.goToRunPage(this.runPage + 1));

			prev.disabled = this.runPage === 0;
			next.disabled = this.runPage >= pages - 1;
		}
	}

	private goToRunPage(page: number): void {
		this.runPage = Math.max(0, page);
		this.render();
	}

	private appLabel(key: string): string {
		const app = this.workspaces.apps().find(candidate => candidate.key === key);

		return app ? `${app.project.name} / ${app.app.name}` : key.split('/').pop() ?? key;
	}

	private outcomeLabel(outcome: string): string {
		switch (outcome) {
			case 'queued': return localize('actionPlatform.routine.outcomeQueued', "Queued");
			case 'skipped': return localize('actionPlatform.routine.outcomeSkipped', "Skipped");
			case 'failed': return localize('actionPlatform.routine.outcomeFailed', "Failed");
			default: return outcome;
		}
	}

	private field(parent: HTMLElement, label: string): HTMLElement {
		const wrap = append(parent, $('label.ap-rt-field'));

		append(wrap, $('span.ap-rt-label')).textContent = label;

		return wrap;
	}

	private chips(parent: HTMLElement, store: DisposableStore, items: readonly { readonly label: string; readonly selected: boolean; readonly run: () => void }[]): void {
		const row = append(parent, $('.ap-rt-chips'));

		for (const item of items) {
			const chip = button(row, `.ap-rt-chip${item.selected ? '.selected' : ''}`, item.label, store, item.run);

			chip.setAttribute('aria-pressed', String(item.selected));
		}
	}

	private startEditing(draft: IDraft): void {
		this.draft = draft;
		this.snapshot = JSON.stringify(draft);
		this.editing = true;
		this.attempted = false;
		this.freqOverride = undefined;
		this.skillsOpen = false;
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

	private fieldError(parent: HTMLElement, problem: string | undefined, key: string): void {
		const error = append(parent, $('.ap-rt-field-error'));

		error.setAttribute('role', 'alert');
		error.textContent = this.attempted && problem === key ? this.problemText(key) : '';
	}

	private sectionTitle(parent: HTMLElement, icon: ThemeIcon, text: string): HTMLElement {
		const head = append(parent, $('.ap-rt-section-head'));

		append(head, $(`span.ap-rt-section-icon${ThemeIcon.asCSSSelector(icon)}`)).setAttribute('aria-hidden', 'true');
		append(head, $('h2')).textContent = text;

		return head;
	}

	private renderForm(page: HTMLElement, store: DisposableStore, existing: IRoutine | undefined): void {
		const draft = this.draft;
		const problem = validateRoutine(draft);
		const scroll = this.scroller = append(page, $('.ap-rt-scroll'));
		const head = append(scroll, $('.ap-rt-form-head'));

		append(head, $('h1')).textContent = existing ? localize('actionPlatform.routine.editTitle', "Edit Routine") : localize('actionPlatform.routine.newTitle', "New Routine");
		append(head, $('.ap-rt-sub')).textContent = localize('actionPlatform.routine.subtitle', "Schedule an agent to work across your apps.");

		const grid = append(scroll, $('.ap-rt-grid'));
		const main = append(grid, $('.ap-rt-main'));
		const side = append(grid, $('.ap-rt-aside'));

		const nameField = this.field(main, localize('actionPlatform.routine.name', "Name"));
		const name = append(nameField, $('input')) as HTMLInputElement;

		name.value = draft.name;
		name.placeholder = localize('actionPlatform.routine.namePlaceholder', "e.g. Nightly dependency review");
		name.classList.toggle('invalid', this.attempted && problem === 'name');
		store.add(addDisposableListener(name, EventType.INPUT, () => draft.name = name.value));
		this.fieldError(nameField, problem, 'name');

		this.renderPrompt(main, store, problem);
		this.renderApps(main, store, problem);
		this.renderSkills(main, store, problem);
		this.renderSchedule(side, store, problem);
		this.renderAutonomy(side, store);
		this.renderPermissions(side, store);
		this.renderLimits(side, store);

		const footer = append(page, $('.ap-rt-footer'));
		const left = append(footer, $('.ap-rt-footer-side'));
		const right = append(footer, $('.ap-rt-footer-side'));
		const buttons: HTMLButtonElement[] = [];
		const save = (active: boolean) => this.run(async () => {
			if (this.saving) {
				return;
			}

			this.attempted = true;

			if (validateRoutine(draft)) {
						this.render();

				return;
			}

			this.saving = true;
			buttons.forEach(entry => entry.disabled = true);

			const fields = { name: draft.name.trim(), prompt: draft.prompt, cron: draft.cron.trim(), appKeys: draft.appKeys, skills: draft.skills, autonomy: draft.autonomy, powers: effectivePowers(draft.powers, draft.autonomy), maxTasks: draft.maxTasks, skipIfActive: draft.skipIfActive };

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
			}
		});

		button(left, '.ap-rt-btn.tertiary', localize('actionPlatform.routine.cancel', "Cancel"), store, () => this.leaveForm(existing));

		if (existing) {
			buttons.push(button(right, '.ap-rt-btn.primary', localize('actionPlatform.routine.save', "Save"), store, () => save(existing.active)));
		} else {
			buttons.push(button(right, '.ap-rt-btn', localize('actionPlatform.routine.createPaused', "Create as Paused"), store, () => save(false)));
			buttons.push(button(right, '.ap-rt-btn.primary', localize('actionPlatform.routine.createActivate', "Create and Activate"), store, () => save(true)));
		}

		buttons.forEach(entry => entry.disabled = this.saving);
	}

	private problemText(problem: string): string {
		switch (problem) {
			case 'name': return localize('actionPlatform.routine.errName', "Give the routine a name.");
			case 'prompt': return localize('actionPlatform.routine.errPrompt', "Write a prompt or add a skill.");
			case 'cron': return localize('actionPlatform.routine.errCron', "The schedule is not a valid five-field cron expression.");
			case 'apps': return localize('actionPlatform.routine.errApps', "Pick at least one app.");
			default: return localize('actionPlatform.routine.errSkill', "A skill needs a name without spaces and, when you wrote it, instructions.");
		}
	}

	private renderPrompt(parent: HTMLElement, store: DisposableStore, problem: string | undefined): void {
		const draft = this.draft;
		const field = this.field(parent, localize('actionPlatform.routine.promptLabel', "Prompt"));
		const box = append(field, $('.ap-rt-prompt-box'));
		const text = append(box, $('textarea')) as HTMLTextAreaElement;

		text.value = draft.prompt;
		text.placeholder = localize('actionPlatform.routine.promptPlaceholder', "Describe what the agent should check, decide and do on each run...");
		box.classList.toggle('expanded', this.promptExpanded);
		box.classList.toggle('invalid', this.attempted && problem === 'prompt');
		store.add(addDisposableListener(text, EventType.INPUT, () => draft.prompt = text.value));

		const bar = append(box, $('.ap-rt-prompt-bar'));
		const expand = button(bar, '.ap-rt-icon-btn', '', store, () => {
			this.promptExpanded = !this.promptExpanded;
			box.classList.toggle('expanded', this.promptExpanded);
			expand.className = `ap-rt-icon-btn ${ThemeIcon.asClassName(this.promptExpanded ? Codicon.screenNormal : Codicon.screenFull)}`;
			expand.title = this.promptExpanded ? localize('actionPlatform.routine.collapsePrompt', "Collapse Editor") : localize('actionPlatform.routine.expandPrompt', "Expand Editor");
		});

		expand.className = `ap-rt-icon-btn ${ThemeIcon.asClassName(this.promptExpanded ? Codicon.screenNormal : Codicon.screenFull)}`;
		expand.title = this.promptExpanded ? localize('actionPlatform.routine.collapsePrompt', "Collapse Editor") : localize('actionPlatform.routine.expandPrompt', "Expand Editor");
		expand.setAttribute('aria-label', expand.title);
		this.fieldError(field, problem, 'prompt');
	}

	private renderApps(parent: HTMLElement, store: DisposableStore, problem: string | undefined): void {
		const draft = this.draft;
		const section = append(parent, $('.ap-rt-block'));
		const head = append(section, $('.ap-rt-block-head'));

		append(head, $('h2')).textContent = localize('actionPlatform.routine.appsLabel', "Apps");

		const count = append(head, $('span.ap-rt-count'));
		const choices: IAppChoice[] = this.workspaces.apps().map(app => ({ key: app.key, project: app.project.name, app: app.app.name }));

		if (!choices.length) {
			append(section, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.noWorkspaceApps', "No apps yet. Sign in and sync a workspace first.");
			this.fieldError(section, problem, 'apps');

			return;
		}

		const picker = append(section, $('.ap-rt-picker'));
		const search = append(picker, $('input')) as HTMLInputElement;
		const popover = append(picker, $('.ap-rt-popover'));
		const selected = append(section, $('.ap-rt-selected'));
		const byKey = new Map(choices.map(choice => [choice.key, choice]));
		let query = '';
		let open = false;
		let active = 0;
		let options: IAppChoice[] = [];

		search.placeholder = localize('actionPlatform.routine.appsSearch', "Search apps by name or project...");
		search.setAttribute('role', 'combobox');
		search.setAttribute('aria-controls', 'ap-rt-apps-list');
		search.setAttribute('aria-label', search.placeholder);
		popover.id = 'ap-rt-apps-list';
		popover.setAttribute('role', 'listbox');
		popover.setAttribute('aria-multiselectable', 'true');

		const toggle = (key: string) => {
			draft.appKeys = draft.appKeys.includes(key) ? draft.appKeys.filter(existing => existing !== key) : [...draft.appKeys, key];
			renderAll();
		};
		const renderSelected = () => {
			clearNode(selected);
			count.textContent = localize('actionPlatform.routine.appsSelected', "{0} selected", draft.appKeys.length);

			for (const key of draft.appKeys) {
				const choice = byKey.get(key);
				const row = append(selected, $('.ap-rt-selected-row'));

				append(row, $(`span${ThemeIcon.asCSSSelector(Codicon.repo)}`)).setAttribute('aria-hidden', 'true');
				append(row, $('span.ap-rt-selected-project')).textContent = choice?.project ?? key.split('/')[0];
				append(row, $('span.ap-rt-selected-sep')).textContent = '/';
				append(row, $('span.ap-rt-selected-app')).textContent = choice?.app ?? key.split('/').pop() ?? key;

				const remove = button(row, `.ap-rt-icon-btn.${ThemeIcon.asClassName(Codicon.close).split(' ').join('.')}`, '', store, () => toggle(key));

				remove.title = localize('actionPlatform.routine.removeApp', "Remove");
				remove.setAttribute('aria-label', localize('actionPlatform.routine.removeAppNamed', "Remove {0}", choice?.app ?? key));
			}
		};
		const renderOptions = () => {
			let activeRow: HTMLElement | undefined;

			clearNode(popover);
			popover.classList.toggle('open', open);
			search.setAttribute('aria-expanded', String(open));
			options = [];

			if (!open) {
				return;
			}

			const groups = groupAppChoices(choices, query);

			if (!groups.length) {
				append(popover, $('.ap-rt-hint.pad')).textContent = localize('actionPlatform.routine.appsNone', "No apps match.");
			}

			for (const group of groups) {
				append(popover, $('.ap-rt-group')).textContent = group.project;

				for (const choice of group.apps) {
					const index = options.push(choice) - 1;
					const checked = draft.appKeys.includes(choice.key);
					const row = append(popover, $(`.ap-rt-option${index === active ? '.active' : ''}${checked ? '.checked' : ''}`));

					if (index === active) {
						activeRow = row;
					}

					row.setAttribute('role', 'option');
					row.setAttribute('aria-selected', String(checked));
					append(row, $(`span${ThemeIcon.asCSSSelector(checked ? Codicon.check : Codicon.blank)}`)).setAttribute('aria-hidden', 'true');
					append(row, $('span')).textContent = choice.app;
					store.add(addDisposableListener(row, EventType.MOUSE_DOWN, e => {
						e.preventDefault();
						active = index;
						toggle(choice.key);
					}));
				}
			}

			activeRow?.scrollIntoView({ block: 'nearest' });
		};
		const renderAll = () => {
			renderSelected();
			renderOptions();
		};

		store.add(addDisposableListener(search, EventType.FOCUS, () => {
			open = true;
			renderOptions();
		}));
		store.add(addDisposableListener(search, EventType.INPUT, () => {
			query = search.value;
			active = 0;
			open = true;
			renderOptions();
		}));
		store.add(addDisposableListener(search, EventType.KEY_DOWN, e => {
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				e.preventDefault();
				open = true;
				active = options.length ? (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length : 0;
				renderOptions();
			} else if (e.key === 'Enter' && open && options[active]) {
				e.preventDefault();
				toggle(options[active].key);
			} else if (e.key === 'Escape' && open) {
				e.preventDefault();
				e.stopPropagation();
				open = false;
				renderOptions();
			}
		}));
		store.add(addDisposableListener(search, EventType.BLUR, () => {
			open = false;
			renderOptions();
		}));
		renderAll();
		this.fieldError(section, problem, 'apps');
	}

	private addSkill(skill: RoutineSkill): void {
		const draft = this.draft;

		draft.skills = [...draft.skills.filter(existing => existing.name !== skill.name), skill];
		this.render();
	}

	private renderSkills(parent: HTMLElement, store: DisposableStore, problem: string | undefined): void {
		const draft = this.draft;
		const section = append(parent, $('.ap-rt-block'));
		const head = append(section, $('.ap-rt-block-head'));

		append(head, $('h2')).textContent = localize('actionPlatform.routine.skillsLabel', "Skills");
		append(section, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.skillsHint', "Combine skills to give the agent the right capabilities for this routine.");

		const row = append(section, $('.ap-rt-skill-chips'));
		const add = button(row, '.ap-rt-btn.small', localize('actionPlatform.routine.addSkillButton', "+ Add skill"), store, () => {
			this.skillsOpen = !this.skillsOpen;
			this.render();
		});

		add.setAttribute('aria-expanded', String(this.skillsOpen));

		for (const skill of draft.skills) {
			const chip = append(row, $('.ap-rt-skill-chip'));

			append(chip, $('span')).textContent = skill.name;
			append(chip, $('span.ap-rt-chip-kind')).textContent = skill.kind === 'inline' ? localize('actionPlatform.routine.ownSkill', "own") : '';

			const remove = button(chip, `.ap-rt-icon-btn.${ThemeIcon.asClassName(Codicon.close).split(' ').join('.')}`, '', store, () => {
				draft.skills = draft.skills.filter(existing => existing.name !== skill.name);
				this.render();
			});

			remove.title = localize('actionPlatform.routine.removeSkill', "Remove");
			remove.setAttribute('aria-label', localize('actionPlatform.routine.removeSkillNamed', "Remove {0}", skill.name));
		}

		this.fieldError(section, problem, 'skill');

		if (!this.skillsOpen) {
			return;
		}

		const panel = append(section, $('.ap-rt-skill-panel'));
		const tabs: readonly (readonly [SkillTab, string])[] = [
			['library', localize('actionPlatform.routine.tabLibrary', "My Library")],
			['hub', localize('actionPlatform.routine.tabHub', "Hub")],
			['installed', localize('actionPlatform.routine.tabInstalled', "Installed")],
			['name', localize('actionPlatform.routine.tabByName', "By name")],
			['write', localize('actionPlatform.routine.tabWrite', "Write my own")],
		];

		store.add(addDisposableListener(panel, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				e.stopPropagation();
				this.skillsOpen = false;
				this.render();
			}
		}));
		this.chips(panel, store, tabs.map(([id, label]) => ({ label, selected: this.skillTab === id, run: () => { this.skillTab = id; this.render(); } })));

		const body = append(panel, $('.ap-rt-skill-body'));

		switch (this.skillTab) {
			case 'library': return this.renderLibrary(body, store);
			case 'hub': return this.renderHub(body, store);
			case 'installed': return this.renderInstalled(body, store);
			case 'name': return this.renderByName(body, store);
			default: return this.renderWrite(body, store);
		}
	}

	private renderSchedule(parent: HTMLElement, store: DisposableStore, problem: string | undefined): void {
		const draft = this.draft;
		const section = append(parent, $('.ap-rt-panel'));

		this.sectionTitle(section, Codicon.calendar, localize('actionPlatform.routine.schedule', "Schedule"));

		const base = specFromCron(draft.cron);
		const spec = (): IScheduleSpec => ({ ...base, frequency: this.freqOverride ?? base.frequency, cron: draft.cron });
		const apply = (change: Partial<IScheduleSpec>) => {
			const next = { ...spec(), ...change };

			this.freqOverride = next.frequency;
			draft.cron = cronFromSpec(next);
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

		frequency.setAttribute('aria-label', localize('actionPlatform.routine.frequency', "Frequency"));

		for (const id of SCHEDULE_FREQUENCIES) {
			frequency.add(new Option(names[id], id));
		}

		frequency.value = current.frequency;
		store.add(addDisposableListener(frequency, EventType.CHANGE, () => apply({ frequency: frequency.value as ScheduleFrequency })));

		const pad = (value: number) => String(value).padStart(2, '0');

		if (current.frequency === 'hourly') {
			const minute = append(row, $('input')) as HTMLInputElement;

			minute.type = 'number';
			minute.min = '0';
			minute.max = '59';
			minute.value = String(current.minute);
			minute.title = localize('actionPlatform.routine.atMinute', "Minute of the hour");
			minute.setAttribute('aria-label', minute.title);
			store.add(addDisposableListener(minute, EventType.CHANGE, () => apply({ minute: Math.min(59, Math.max(0, Math.floor(Number(minute.value)) || 0)) })));
		} else if (current.frequency !== 'custom') {
			const time = append(row, $('input')) as HTMLInputElement;

			time.type = 'time';
			time.value = `${pad(current.hour)}:${pad(current.minute)}`;
			time.setAttribute('aria-label', localize('actionPlatform.routine.time', "Time"));
			store.add(addDisposableListener(time, EventType.CHANGE, () => {
				const [hour, minute] = time.value.split(':').map(Number);

				if (Number.isFinite(hour) && Number.isFinite(minute)) {
					apply({ hour, minute });
				}
			}));
		}

		if (current.frequency === 'weekly') {
			const day = append(section, $('select')) as HTMLSelectElement;
			const days = [localize('actionPlatform.routine.sunday', "Sunday"), localize('actionPlatform.routine.monday', "Monday"), localize('actionPlatform.routine.tuesday', "Tuesday"), localize('actionPlatform.routine.wednesday', "Wednesday"), localize('actionPlatform.routine.thursday', "Thursday"), localize('actionPlatform.routine.friday', "Friday"), localize('actionPlatform.routine.saturday', "Saturday")];

			day.setAttribute('aria-label', localize('actionPlatform.routine.weekday', "Day of the week"));
			days.forEach((label, index) => day.add(new Option(label, String(index))));
			day.value = String(current.weekday);
			store.add(addDisposableListener(day, EventType.CHANGE, () => apply({ weekday: Number(day.value) })));
		}

		const zone = append(section, $('.ap-rt-line'));

		append(zone, $(`span${ThemeIcon.asCSSSelector(Codicon.globe)}`)).setAttribute('aria-hidden', 'true');
		append(zone, $('span')).textContent = Intl.DateTimeFormat().resolvedOptions().timeZone;

		const toggle = button(section, '.ap-rt-disclosure', localize('actionPlatform.routine.cronExpression', "Cron expression"), store, () => {
			this.cronOpen = !this.cronOpen;
			this.render();
		});

		toggle.classList.add(...ThemeIcon.asClassName(this.cronOpen ? Codicon.chevronDown : Codicon.chevronRight).split(' '));
		toggle.setAttribute('aria-expanded', String(this.cronOpen));

		const next = append(section, $('.ap-rt-line'));
		const update = () => {
			const at = parseCron(draft.cron) ? nextCronRun(draft.cron, Date.now()) : undefined;

			next.textContent = at === undefined ? localize('actionPlatform.routine.cronInvalid', "Not a valid cron expression: minute hour day month weekday.") : localize('actionPlatform.routine.nextRunAt', "Next run: {0}", new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
			next.classList.toggle('invalid', at === undefined);
		};

		if (this.cronOpen) {
			const cron = append(section, $('input.ap-rt-mono')) as HTMLInputElement;

			cron.value = draft.cron;
			cron.readOnly = current.frequency !== 'custom';
			cron.setAttribute('aria-label', localize('actionPlatform.routine.cronLabel', "Cron expression"));
			store.add(addDisposableListener(cron, EventType.INPUT, () => {
				draft.cron = cron.value;
				update();
			}));
			section.insertBefore(cron, next);
		}

		append(next, $('span'));
		update();
		this.fieldError(section, problem, 'cron');

		const notice = append(section, $('.ap-rt-line.muted'));

		append(notice, $(`span${ThemeIcon.asCSSSelector(Codicon.info)}`)).setAttribute('aria-hidden', 'true');
		append(notice, $('span')).textContent = localize('actionPlatform.routine.localOnly', "Runs only while Action Studio is open.");
		next.parentElement!.insertBefore(next, notice);
	}

	private renderAutonomy(parent: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(parent, $('.ap-rt-panel'));

		this.sectionTitle(section, Codicon.shield, localize('actionPlatform.routine.autonomyLabel', "Autonomy"));

		const group = append(section, $('.ap-rt-segmented'));

		group.setAttribute('role', 'radiogroup');
		group.setAttribute('aria-label', localize('actionPlatform.routine.autonomyLabel', "Autonomy"));

		for (const level of AUTONOMY_LEVELS) {
			const option = button(group, `.ap-rt-segment${draft.autonomy === level ? '.selected' : ''}`, autonomyLabel(level), store, () => {
				draft.autonomy = level;
				draft.powers = effectivePowers(draft.powers, level);
				this.render();
			});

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
		const section = append(parent, $('.ap-rt-panel.plain'));

		append(section, $('.ap-rt-label')).textContent = localize('actionPlatform.routine.mayLabel', "The agent may");

		const powers: readonly (readonly [keyof IRoutinePowers, string])[] = [
			['issues', localize('actionPlatform.routine.mayIssues', "Create issues")],
			['fix', localize('actionPlatform.routine.mayFix', "Implement fixes in a worktree")],
			['pullRequest', localize('actionPlatform.routine.mayPr', "Open pull requests")],
			['ship', localize('actionPlatform.routine.mayShip', "Merge and release")],
		];

		for (const [key, label] of powers) {
			const locked = key === 'ship' && draft.autonomy !== 'full';
			const row = append(section, $(`label.ap-rt-check${locked ? '.disabled' : ''}`));
			const box = append(row, $('input')) as HTMLInputElement;

			box.type = 'checkbox';
			box.checked = locked ? false : draft.powers[key];
			box.disabled = locked;
			store.add(addDisposableListener(box, EventType.CHANGE, () => draft.powers = { ...draft.powers, [key]: box.checked }));
			append(row, $('span')).textContent = label;

			if (locked) {
				row.title = localize('actionPlatform.routine.requiresFull', "Requires Full autonomy.");
			}
		}
	}

	private renderLimits(parent: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(parent, $('.ap-rt-panel.plain'));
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

		const minus = button(stepper, `.ap-rt-icon-btn.${ThemeIcon.asClassName(Codicon.remove).split(' ').join('.')}`, '', store, () => set(draft.maxTasks - 1));
		const plus = button(stepper, `.ap-rt-icon-btn.${ThemeIcon.asClassName(Codicon.add).split(' ').join('.')}`, '', store, () => set(draft.maxTasks + 1));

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

	private skillRow(parent: HTMLElement, name: string, description: string, store: DisposableStore, actions: readonly (readonly [string, () => unknown])[]): void {
		const row = append(parent, $('.ap-rt-skill-row'));
		const text = append(row, $('.ap-rt-skill-text'));

		append(text, $('.ap-rt-skill-name')).textContent = name;
		append(text, $('.ap-rt-hint')).textContent = description;

		for (const [label, run] of actions) {
			button(row, '.ap-rt-btn.small', label, store, run);
		}
	}

	private renderLibrary(body: HTMLElement, store: DisposableStore): void {
		const library = this.routines.library();

		if (!library.length) {
			append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.libraryEmpty', "Nothing saved yet. Write a skill and tick Save to my skills library.");
		}

		for (const skill of library) {
			this.skillRow(body, skill.name, skill.description, store, [
				[localize('actionPlatform.routine.use', "Use"), () => this.addSkill({ kind: 'inline', name: skill.name, description: skill.description, body: skill.body })],
				[localize('actionPlatform.routine.editSkill', "Edit"), () => this.openWriter(skill)],
				[localize('actionPlatform.routine.deleteSkill', "Delete"), () => this.run(() => this.routines.deleteSkill(skill.name))],
			]);
		}

		append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.libraryHint', "Your own skills, saved on this machine. Use copies the instructions into this routine.");
	}

	private openWriter(skill: Pick<ISavedSkill, 'name' | 'description' | 'body'>): void {
		this.write = { name: skill.name, description: skill.description, body: skill.body, save: true };
		this.skillTab = 'write';
		this.render();
	}

	private renderHub(body: HTMLElement, store: DisposableStore): void {
		const row = append(body, $('.ap-rt-search'));
		const input = append(row, $('input')) as HTMLInputElement;

		input.value = this.hubQuery;
		input.placeholder = localize('actionPlatform.routine.hubSearch', "Search the hub");
		input.setAttribute('aria-label', input.placeholder);

		const search = async () => {
			this.hubQuery = input.value;
			this.hubBusy = localize('actionPlatform.routine.hubSearching', "Searching...");
			this.hubError = undefined;
			this.render();

			try {
				this.hubItems = await this.routines.searchHub(this.hubQuery);
			} catch (err) {
				this.hubItems = [];
				this.hubError = toErrorMessage(err);
			}

			this.hubBusy = undefined;
			this.render();
		};

		store.add(addDisposableListener(input, EventType.INPUT, () => this.hubQuery = input.value));
		store.add(addDisposableListener(input, EventType.KEY_DOWN, e => {
			if (e.key === 'Enter') {
				search();
			}
		}));
		button(row, '.ap-rt-btn', localize('actionPlatform.routine.hubSearchButton', "Search"), store, search);

		if (this.hubBusy) {
			append(body, $('.ap-rt-hint')).textContent = this.hubBusy;
		}

		if (this.hubError) {
			const error = append(body, $('.ap-rt-error'));

			error.setAttribute('role', 'alert');
			error.textContent = this.hubError;
		}

		if (!this.hubItems && !this.hubBusy) {
			search();
		}

		for (const item of this.hubItems ?? []) {
			this.skillRow(body, item.version ? `${item.slug} v${item.version}` : item.slug, item.description, store, [
				[localize('actionPlatform.routine.install', "Install and Add"), () => this.run(async () => {
					this.hubBusy = localize('actionPlatform.routine.hubInstalling', "Installing {0}...", item.slug);
					this.render();

					try {
						await this.routines.installFromHub(item.slug);
						this.installed = undefined;
						this.addSkill({ kind: 'named', name: item.slug });
					} finally {
						this.hubBusy = undefined;
						this.render();
					}
				})],
			]);
		}

		append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.hubHint', "Skills from the Action Platform hub. Install and Add installs the skill and selects it for this routine.");
	}

	private renderInstalled(body: HTMLElement, store: DisposableStore): void {
		if (!this.installed) {
			append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.loading', "Loading...");
			this.routines.installedSkills().then(skills => {
				this.installed = skills;
				this.render();
			});

			return;
		}

		if (!this.installed.length) {
			append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.installedEmpty', "No skills found in ~/.claude/skills. Install one from the Hub.");
		}

		for (const skill of this.installed) {
			this.skillRow(body, skill.name, skill.description, store, [
				[this.draft.skills.some(existing => existing.name === skill.name) ? localize('actionPlatform.routine.added', "Added") : localize('actionPlatform.routine.add', "Add"), () => this.addSkill({ kind: 'named', name: skill.name })],
				[localize('actionPlatform.routine.editCopy', "Edit a Copy"), () => this.openWriter({ name: `${skill.name}-copy`, description: skill.description, body: skill.body })],
			]);
		}

		append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.installedHint', "Installed on this machine. Edit a Copy leaves the original untouched.");
	}

	private renderByName(body: HTMLElement, store: DisposableStore): void {
		const row = append(body, $('.ap-rt-search'));
		const input = append(row, $('input.ap-rt-mono')) as HTMLInputElement;

		input.value = this.nameInput;
		input.placeholder = 'plugin:skill';
		input.setAttribute('aria-label', localize('actionPlatform.routine.skillNameLabel', "Skill name or plugin:skill"));
		store.add(addDisposableListener(input, EventType.INPUT, () => this.nameInput = input.value));
		button(row, '.ap-rt-btn', localize('actionPlatform.routine.add', "Add"), store, () => {
			const value = this.nameInput.trim();

			if (/^[a-z0-9][a-z0-9:_-]*$/i.test(value)) {
				this.nameInput = '';
				this.addSkill({ kind: 'named', name: value });
			}
		});
		append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.byNameHint', "Not installed? The run continues with the prompt.");
	}

	private renderWrite(body: HTMLElement, store: DisposableStore): void {
		const write = this.write;
		const top = append(body, $('.ap-rt-row-fields'));
		const name = append(this.field(top, localize('actionPlatform.routine.writeName', "Skill name")), $('input.ap-rt-mono')) as HTMLInputElement;
		const description = append(this.field(top, localize('actionPlatform.routine.writeDescription', "When to use it (description)")), $('input')) as HTMLInputElement;
		const instructions = append(this.field(body, localize('actionPlatform.routine.writeBody', "Instructions (Markdown, the body of SKILL.md)")), $('textarea.ap-rt-mono')) as HTMLTextAreaElement;

		name.value = write.name;
		description.value = write.description;
		instructions.rows = 9;
		instructions.value = write.body;
		store.add(addDisposableListener(name, EventType.INPUT, () => write.name = name.value));
		store.add(addDisposableListener(description, EventType.INPUT, () => write.description = description.value));
		store.add(addDisposableListener(instructions, EventType.INPUT, () => write.body = instructions.value));

		const saveRow = append(body, $('label.ap-rt-check'));
		const save = append(saveRow, $('input')) as HTMLInputElement;

		save.type = 'checkbox';
		save.checked = write.save;
		store.add(addDisposableListener(save, EventType.CHANGE, () => write.save = save.checked));
		append(saveRow, $('span')).textContent = localize('actionPlatform.routine.saveLibrary', "Save to my skills library");

		const error = append(body, $('.ap-rt-error'));

		error.setAttribute('role', 'alert');
		button(body, '.ap-rt-btn', localize('actionPlatform.routine.addSkill', "Add Skill to Routine"), store, () => this.run(async () => {
			const skill = { name: write.name.trim(), description: write.description.trim(), body: write.body.trim() };

			if (!/^[a-z0-9][a-z0-9:_-]*$/i.test(skill.name) || !skill.body) {
				error.textContent = localize('actionPlatform.routine.writeInvalid', "Give the skill a name without spaces and write its instructions.");

				return;
			}

			if (write.save) {
				await this.routines.saveSkill(skill);
			}

			this.addSkill({ kind: 'inline', ...skill });
		}));
		append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.writeHint', "Each run gives the agent these instructions with the task, and it follows them first.");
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
