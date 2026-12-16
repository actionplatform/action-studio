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
import { DEFAULT_MAX_TASKS, DEFAULT_POWERS, IHubItem, IRoutine, IRoutinePowers, nextCronRun, parseCron, routineStatus, RoutineSkill, routineTasks, SCHEDULE_PRESETS, validateRoutine } from '../common/actionPlatformRoutines.js';
import { ActionPlatformTaskInput } from './actionPlatformMissionControlEditor.js';
import { button } from './actionPlatformMissionControlParts.js';
import { nextRunLabel, scheduleLabel, statusLabel } from './actionPlatformRoutineParts.js';
import { IActionPlatformRoutineRunner } from './actionPlatformRoutineRunner.js';
import { IActionPlatformRoutines, IInstalledSkill, ISavedSkill } from './actionPlatformRoutinesService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';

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

	constructor(readonly routineId: string, private name = '') {
		super();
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
	return { id: undefined, name: '', prompt: '', cron: SCHEDULE_PRESETS[1].cron, appKeys: [], skills: [], autonomy: 'safe', powers: DEFAULT_POWERS, maxTasks: DEFAULT_MAX_TASKS, skipIfActive: true };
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
	private skillTab: SkillTab = 'library';
	private write: IWriteDraft = { name: '', description: '', body: '', save: true };
	private hubQuery = '';
	private hubItems: IHubItem[] | undefined;
	private hubBusy: string | undefined;
	private hubError: string | undefined;
	private installed: IInstalledSkill[] | undefined;
	private nameInput = '';
	private error: string | undefined;
	private notice: string | undefined;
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

		if (this.routineId !== input.routineId || this.routineId === 'new') {
			this.routineId = input.routineId;
			this.editing = input.routineId === 'new';
			this.draft = emptyDraft();
			this.error = undefined;
			this.notice = undefined;
		}

		await Promise.all([this.routines.ready, this.tasks.ready]);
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
		const scroll = root.scrollTop;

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

		root.scrollTop = scroll;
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
			this.draft = draftOf(routine);
			this.editing = true;
			this.error = undefined;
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
			[localize('actionPlatform.routine.apps', "Apps"), routine.appKeys.map(key => key.split('/').pop()).join(', ')],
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

		append(runs, $('.ap-rt-card-title')).textContent = localize('actionPlatform.routine.recent', "Recent runs");

		if (!routine.runs.length) {
			append(runs, $('.ap-rt-empty')).textContent = localize('actionPlatform.routine.noRuns', "No runs yet. Use Run Now to try it.");
		}

		for (const run of [...routine.runs].reverse()) {
			const row = append(runs, $('.ap-rt-run'));
			const body = append(row, $('.ap-rt-run-body'));

			append(row, $(`span.ap-rt-dot.${run.outcome === 'queued' ? 'active' : run.outcome === 'failed' ? 'needs' : 'paused'}`));
			row.insertBefore(row.lastElementChild!, body);
			append(body, $('.ap-rt-run-title')).textContent = run.detail;
			append(body, $('.ap-rt-run-meta')).textContent = new Date(run.at).toLocaleString();

			for (const taskId of run.taskIds) {
				button(body, '.ap-rt-link', localize('actionPlatform.routine.openTask', "Open {0}", taskId), store, () => this.editorService.openEditor(new ActionPlatformTaskInput(taskId, this.tasks.get(taskId)?.title), { pinned: true }));
			}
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

	private renderForm(page: HTMLElement, store: DisposableStore, existing: IRoutine | undefined): void {
		const draft = this.draft;
		const head = append(page, $('.ap-rt-head'));

		append(append(head, $('.ap-rt-title')), $('h1')).textContent = existing ? localize('actionPlatform.routine.editTitle', "Edit Routine") : localize('actionPlatform.routine.newTitle', "New Routine");

		const name = append(this.field(page, localize('actionPlatform.routine.name', "Name")), $('input')) as HTMLInputElement;

		name.value = draft.name;
		store.add(addDisposableListener(name, EventType.INPUT, () => draft.name = name.value));

		const prompt = append(this.field(page, localize('actionPlatform.routine.promptLabel', "Prompt: what should the agent decide and do each run")), $('textarea')) as HTMLTextAreaElement;

		prompt.rows = 6;
		prompt.value = draft.prompt;
		store.add(addDisposableListener(prompt, EventType.INPUT, () => draft.prompt = prompt.value));

		this.renderSchedule(page, store);
		this.renderApps(page, store);
		this.renderSkills(page, store);
		this.renderAutonomy(page, store);

		const limits = append(page, $('.ap-rt-row-fields'));
		const max = append(this.field(limits, localize('actionPlatform.routine.maxTasks', "Max tasks per run")), $('input')) as HTMLInputElement;

		max.type = 'number';
		max.min = '1';
		max.value = String(draft.maxTasks);
		store.add(addDisposableListener(max, EventType.INPUT, () => draft.maxTasks = Math.max(1, Math.floor(Number(max.value)) || 1)));

		const skip = append(append(limits, $('label.ap-rt-check')), $('input')) as HTMLInputElement;

		skip.type = 'checkbox';
		skip.checked = draft.skipIfActive;
		store.add(addDisposableListener(skip, EventType.CHANGE, () => draft.skipIfActive = skip.checked));
		append(skip.parentElement!, $('span')).textContent = localize('actionPlatform.routine.skipIfActive', "Skip if the last run is still active");

		const error = append(page, $('.ap-rt-error'));

		error.setAttribute('role', 'alert');
		error.textContent = this.error ?? '';

		const actions = append(page, $('.ap-rt-actions.footer'));
		const save = (active: boolean) => this.run(async () => {
			const problem = validateRoutine(draft);

			if (problem) {
				this.error = this.problemText(problem);
				this.render();

				return;
			}

			const saved = existing
				? await this.routines.update(existing.id, current => ({ ...current, name: draft.name.trim(), prompt: draft.prompt, cron: draft.cron.trim(), appKeys: draft.appKeys, skills: draft.skills, autonomy: draft.autonomy, powers: draft.powers, maxTasks: draft.maxTasks, skipIfActive: draft.skipIfActive }))
				: await this.routines.create({ name: draft.name.trim(), prompt: draft.prompt, cron: draft.cron.trim(), appKeys: draft.appKeys, skills: draft.skills, autonomy: draft.autonomy, powers: draft.powers, maxTasks: draft.maxTasks, skipIfActive: draft.skipIfActive, active });

			this.error = undefined;
			this.editing = false;
			this.routineId = saved.id;
			await this.editorService.openEditor(new ActionPlatformRoutineInput(saved.id, saved.name), { pinned: true });

			if (!existing) {
				await this.group.closeEditor(this.input ?? undefined);
			}
		});

		if (existing) {
			button(actions, '.ap-rt-btn.primary', localize('actionPlatform.routine.save', "Save"), store, () => save(existing.active));
			button(actions, '.ap-rt-btn', localize('actionPlatform.routine.cancel', "Cancel"), store, () => {
				this.editing = false;
				this.render();
			});
		} else {
			button(actions, '.ap-rt-btn.primary', localize('actionPlatform.routine.createActivate', "Create and Activate"), store, () => save(true));
			button(actions, '.ap-rt-btn', localize('actionPlatform.routine.createPaused', "Create as Paused"), store, () => save(false));
		}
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

	private renderSchedule(page: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(page, $('.ap-rt-section'));
		const custom = !SCHEDULE_PRESETS.some(preset => preset.cron === draft.cron.trim());

		append(section, $('.ap-rt-label')).textContent = localize('actionPlatform.routine.schedule', "Schedule");
		this.chips(section, store, [
			...SCHEDULE_PRESETS.map(preset => ({ label: scheduleLabel(preset.cron), selected: preset.cron === draft.cron.trim(), run: () => { draft.cron = preset.cron; this.render(); } })),
			{ label: localize('actionPlatform.routine.customCron', "Custom cron"), selected: custom, run: () => { draft.cron = '*/30 * * * *'; this.render(); } },
		]);

		const cron = append(section, $('input.ap-rt-mono')) as HTMLInputElement;
		const hint = append(section, $('.ap-rt-hint'));
		const update = () => {
			const next = parseCron(draft.cron) ? nextCronRun(draft.cron, Date.now()) : undefined;

			hint.textContent = next === undefined ? localize('actionPlatform.routine.cronInvalid', "Not a valid cron expression: minute hour day month weekday.") : localize('actionPlatform.routine.cronNext', "Next run {0}. Runs only while Action Studio is open.", new Date(next).toLocaleString());
		};

		cron.value = draft.cron;
		cron.setAttribute('aria-label', localize('actionPlatform.routine.cronLabel', "Cron expression"));
		store.add(addDisposableListener(cron, EventType.INPUT, () => {
			draft.cron = cron.value;
			update();
		}));
		update();
	}

	private renderApps(page: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(page, $('.ap-rt-section'));

		append(section, $('.ap-rt-label')).textContent = localize('actionPlatform.routine.appsLabel', "Apps");

		const apps = this.workspaces.apps();

		if (!apps.length) {
			append(section, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.noWorkspaceApps', "No apps yet. Sign in and sync a workspace first.");

			return;
		}

		this.chips(section, store, apps.map(app => ({
			label: `${app.project.name} / ${app.app.name}`,
			selected: draft.appKeys.includes(app.key),
			run: () => {
				draft.appKeys = draft.appKeys.includes(app.key) ? draft.appKeys.filter(key => key !== app.key) : [...draft.appKeys, app.key];
				this.render();
			}
		})));
	}

	private renderAutonomy(page: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(page, $('.ap-rt-section'));

		append(section, $('.ap-rt-label')).textContent = localize('actionPlatform.routine.autonomyLabel', "Autonomy");

		const grid = append(section, $('.ap-rt-levels'));

		for (const level of AUTONOMY_LEVELS) {
			const card = button(grid, `.ap-rt-level${draft.autonomy === level ? '.selected' : ''}`, '', store, () => {
				draft.autonomy = level;
				this.render();
			});

			append(card, $('span.ap-rt-level-title')).textContent = autonomyLabel(level);
			append(card, $('span.ap-rt-level-hint')).textContent = autonomyHint(level);
			card.setAttribute('aria-pressed', String(draft.autonomy === level));
		}

		append(section, $('.ap-rt-label')).textContent = localize('actionPlatform.routine.mayLabel', "The agent may");

		const powers: readonly (readonly [keyof IRoutinePowers, string])[] = [
			['issues', localize('actionPlatform.routine.mayIssues', "Create issues")],
			['fix', localize('actionPlatform.routine.mayFix', "Implement fixes in a worktree")],
			['pullRequest', localize('actionPlatform.routine.mayPr', "Open pull requests")],
			['ship', localize('actionPlatform.routine.mayShip', "Merge and release (needs Full)")],
		];

		for (const [key, label] of powers) {
			const row = append(section, $('label.ap-rt-check'));
			const box = append(row, $('input')) as HTMLInputElement;

			box.type = 'checkbox';
			box.checked = draft.powers[key];
			store.add(addDisposableListener(box, EventType.CHANGE, () => draft.powers = { ...draft.powers, [key]: box.checked }));
			append(row, $('span')).textContent = label;
		}
	}

	private addSkill(skill: RoutineSkill): void {
		const draft = this.draft;

		draft.skills = [...draft.skills.filter(existing => existing.name !== skill.name), skill];
		this.render();
	}

	private renderSkills(page: HTMLElement, store: DisposableStore): void {
		const draft = this.draft;
		const section = append(page, $('.ap-rt-section.ap-rt-card'));

		append(section, $('.ap-rt-label')).textContent = localize('actionPlatform.routine.skillsLabel', "Skills: combine as many as you want");

		if (draft.skills.length) {
			this.chips(section, store, draft.skills.map(skill => ({
				label: `${skill.name}${skill.kind === 'inline' ? localize('actionPlatform.routine.ownSkill', " (own)") : ''}  \u00d7`,
				selected: true,
				run: () => {
					draft.skills = draft.skills.filter(existing => existing.name !== skill.name);
					this.render();
				}
			})));
		}

		const tabs: readonly (readonly [SkillTab, string])[] = [
			['library', localize('actionPlatform.routine.tabLibrary', "My Library")],
			['hub', localize('actionPlatform.routine.tabHub', "Hub")],
			['installed', localize('actionPlatform.routine.tabInstalled', "Installed")],
			['name', localize('actionPlatform.routine.tabByName', "By name")],
			['write', localize('actionPlatform.routine.tabWrite', "Write my own")],
		];

		this.chips(section, store, tabs.map(([id, label]) => ({ label, selected: this.skillTab === id, run: () => { this.skillTab = id; this.render(); } })));

		const body = append(section, $('.ap-rt-skill-body'));

		switch (this.skillTab) {
			case 'library': return this.renderLibrary(body, store);
			case 'hub': return this.renderHub(body, store);
			case 'installed': return this.renderInstalled(body, store);
			case 'name': return this.renderByName(body, store);
			default: return this.renderWrite(body, store);
		}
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

	async run(accessor: ServicesAccessor, id: string): Promise<void> {
		const routine = accessor.get(IActionPlatformRoutines).get(id);

		await accessor.get(IEditorService).openEditor(new ActionPlatformRoutineInput(id === 'new' ? 'new' : routine?.id ?? id, routine?.name), { pinned: true });
	}
});
