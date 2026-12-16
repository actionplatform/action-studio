/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformRoutines.css';
import { $, addDisposableListener, append, clearNode, EventType, getActiveElement, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { IAction, Separator, toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewDescriptorService, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IRoutine, RoutineFilter, routineMatchesFilter, routineSearchMatches, RoutineStatus, routineStatus, ROUTINE_FILTERS } from '../common/actionPlatformRoutines.js';
import { button } from './actionPlatformMissionControlParts.js';
import { displayState, filterLabel, nextRunSentence, scheduleLabel, statusIcon, statusLabel, summaryLine } from './actionPlatformRoutineParts.js';
import { ActionPlatformRoutineInput, ACTION_PLATFORM_OPEN_ROUTINE_COMMAND } from './actionPlatformRoutinesEditor.js';
import { IActionPlatformRoutineRunner } from './actionPlatformRoutineRunner.js';
import { IActionPlatformRoutines } from './actionPlatformRoutinesService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';

export const ROUTINES_VIEW_CONTAINER_ID = 'workbench.view.actionPlatformRoutines';
export const ROUTINES_VIEW_ID = 'actionPlatform.routinesView';
export const ACTION_PLATFORM_OPEN_ROUTINES_COMMAND = 'actionPlatform.openRoutines';

const routinesIcon = registerIcon('action-platform-routines-icon', Codicon.history, localize('actionPlatform.routinesIcon', "Icon of the Action Platform Routines view."));

class RoutinesPane extends ViewPane {

	private list: HTMLElement | undefined;
	private chips: HTMLElement | undefined;
	private filter: RoutineFilter = 'all';
	private query = '';
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IActionPlatformRoutines private readonly routines: IActionPlatformRoutines,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IEditorService private readonly editorService: IEditorService,
		@IActionPlatformRoutineRunner private readonly runner: IActionPlatformRoutineRunner,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IContextMenuService private readonly menuService: IContextMenuService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		const root = append(container, $('.ap-rt.ap-rt-side'));

		append(root, $('.ap-rt-intro')).textContent = localize('actionPlatform.routines.intro', "Schedule agents to work across your apps.");

		const search = append(append(root, $('.ap-rt-search-box')), $('input')) as HTMLInputElement;

		search.placeholder = localize('actionPlatform.routines.search', "Search routines...");
		search.setAttribute('aria-label', search.placeholder);
		this._register(addDisposableListener(search, EventType.INPUT, () => {
			this.query = search.value;
			this.refresh();
		}));
		this.chips = append(root, $('.ap-rt-chips'));
		this.list = append(root, $('.ap-rt-list'));
		this.list.setAttribute('role', 'list');
		this.list.setAttribute('aria-label', localize('actionPlatform.routines.listLabel', "Routines"));
		this._register(addDisposableListener(this.list, EventType.KEY_DOWN, e => {
			if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') {
				return;
			}

			const mains = [...this.list!.children].map(row => row.firstElementChild).filter(isHTMLElement);
			const index = mains.indexOf(getActiveElement() as HTMLElement);

			if (index >= 0) {
				e.preventDefault();
				mains[Math.min(mains.length - 1, Math.max(0, index + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
			}
		}));

		const refresh = () => this.refresh();

		this._register(this.routines.onDidChange(refresh));
		this._register(this.tasks.onDidChangeTasks(refresh));
		this._register(this.editorService.onDidActiveEditorChange(refresh));
		Promise.all([this.routines.ready, this.tasks.ready]).then(refresh);
		this.refresh();
	}

	private refresh(): void {
		const list = this.list;
		const chips = this.chips;

		if (!list || !chips) {
			return;
		}

		const store = new DisposableStore();
		const all = this.routines.list().map(routine => ({ routine, status: routineStatus(routine, this.tasks.tasks) }));
		const active = this.editorService.activeEditor instanceof ActionPlatformRoutineInput ? this.editorService.activeEditor.routineId : undefined;

		const focused = getActiveElement();
		const focusedChip = isHTMLElement(focused) && chips.contains(focused) ? [...chips.children].indexOf(focused) : -1;

		this.renderStore.value = store;
		clearNode(chips);
		clearNode(list);

		for (const filter of ROUTINE_FILTERS) {
			const count = all.filter(entry => routineMatchesFilter(entry.status, filter)).length;
			const chip = append(chips, $(`button.ap-rt-chip${filter === this.filter ? '.selected' : ''}`)) as HTMLButtonElement;

			append(chip, $('span')).textContent = filterLabel(filter);
			append(chip, $('span.ap-rt-chip-count')).textContent = String(count);
			chip.setAttribute('aria-pressed', String(filter === this.filter));
			chip.setAttribute('aria-label', localize('actionPlatform.routines.filterCount', "{0}, {1}", filterLabel(filter), count));
			store.add(addDisposableListener(chip, EventType.CLICK, () => {
				this.filter = filter;
				this.refresh();
			}));
		}

		(chips.children[focusedChip] as HTMLElement | undefined)?.focus();

		const shown = all.filter(entry => routineMatchesFilter(entry.status, this.filter) && routineSearchMatches(entry.routine, this.query));

		if (!shown.length) {
			if (all.length) {
				append(list, $('.ap-rt-empty')).textContent = localize('actionPlatform.routines.noMatch', "No routines match.");
			} else {
				const empty = append(list, $('.ap-rt-empty-state'));

				append(empty, $(`span.ap-rt-empty-icon${ThemeIcon.asCSSSelector(Codicon.clock)}`)).setAttribute('aria-hidden', 'true');
				append(empty, $('.ap-rt-empty-title')).textContent = localize('actionPlatform.routines.noneTitle', "No routines yet");
				append(empty, $('.ap-rt-hint')).textContent = localize('actionPlatform.routines.noneHint', "Schedule an agent to check, decide and act on a timer.");
				button(empty, '.ap-rt-btn.primary', localize('actionPlatform.routines.newButton', "New Routine"), store, () => this.commandService.executeCommand(ACTION_PLATFORM_OPEN_ROUTINE_COMMAND, 'new'));
			}
		}

		for (const { routine, status } of shown) {
			const state = displayState(routine, status);
			const row = append(list, $(`.ap-rt-row${routine.id === active ? '.selected' : ''}`));
			const open = append(row, $('button.ap-rt-row-main')) as HTMLButtonElement;
			const head = append(open, $('.ap-rt-row-head'));

			append(head, $(`span.ap-rt-status.${state}${ThemeIcon.asCSSSelector(statusIcon(state))}`)).setAttribute('aria-hidden', 'true');
			append(head, $('span.ap-rt-row-title')).textContent = routine.name;
			append(open, $('.ap-rt-row-meta')).textContent = summaryLine(scheduleLabel(routine.cron), nextRunSentence(routine, status) ?? statusLabel(state));
			open.setAttribute('aria-label', localize('actionPlatform.routines.rowLabel', "{0}, {1}", routine.name, statusLabel(state)));
			open.setAttribute('aria-current', String(routine.id === active));
			store.add(addDisposableListener(open, EventType.CLICK, () => this.open(routine, false)));
			store.add(addDisposableListener(row, EventType.CONTEXT_MENU, e => {
				e.preventDefault();
				this.showMenu(routine, status, e);
			}));

			const more = append(row, $(`button.ap-rt-icon-btn${ThemeIcon.asCSSSelector(Codicon.ellipsis)}`)) as HTMLButtonElement;

			more.title = localize('actionPlatform.routines.moreActions', "More Actions");
			more.setAttribute('aria-label', more.title);
			store.add(addDisposableListener(more, EventType.CLICK, e => {
				e.stopPropagation();
				this.showMenu(routine, status, e);
			}));
		}
	}

	private open(routine: IRoutine, edit: boolean): Promise<unknown> {
		return this.commandService.executeCommand(ACTION_PLATFORM_OPEN_ROUTINE_COMMAND, routine.id, edit);
	}

	private async attempt(action: () => Promise<unknown>): Promise<void> {
		try {
			await action();
		} catch (err) {
			this.notificationService.error(toErrorMessage(err));
		}
	}

	private showMenu(routine: IRoutine, status: RoutineStatus, event: MouseEvent): void {
		const actions: IAction[] = [
			toAction({ id: 'actionPlatform.routines.menu.open', label: localize('actionPlatform.routines.menuOpen', "Open"), run: () => this.open(routine, false) }),
			toAction({ id: 'actionPlatform.routines.menu.run', label: localize('actionPlatform.routines.menuRun', "Run Now"), run: () => this.attempt(() => this.runner.run(routine.id, true)) }),
			toAction({ id: 'actionPlatform.routines.menu.edit', label: localize('actionPlatform.routines.menuEdit', "Edit"), run: () => this.open(routine, true) }),
			toAction({ id: 'actionPlatform.routines.menu.toggle', label: status === 'paused' ? localize('actionPlatform.routines.menuResume', "Resume") : localize('actionPlatform.routines.menuPause', "Pause"), run: () => this.attempt(() => this.routines.update(routine.id, current => ({ ...current, active: !current.active }))) }),
			toAction({ id: 'actionPlatform.routines.menu.duplicate', label: localize('actionPlatform.routines.menuDuplicate', "Duplicate"), run: () => this.attempt(() => this.routines.duplicate(routine.id)) }),
			new Separator(),
			toAction({
				id: 'actionPlatform.routines.menu.archive', label: localize('actionPlatform.routines.menuArchive', "Archive"), run: () => this.attempt(async () => {
					const { confirmed } = await this.dialogService.confirm({ message: localize('actionPlatform.routines.archiveConfirm', "Archive {0}?", routine.name), detail: localize('actionPlatform.routines.archiveDetail', "It stops running. Its tasks stay in Tasks."), primaryButton: localize('actionPlatform.routines.archiveButton', "Archive") });

					if (confirmed) {
						await this.routines.archive(routine.id);
					}
				})
			}),
			toAction({
				id: 'actionPlatform.routines.menu.delete', label: localize('actionPlatform.routines.menuDelete', "Delete"), run: () => this.attempt(async () => {
					const { confirmed } = await this.dialogService.confirm({ message: localize('actionPlatform.routines.deleteConfirm', "Delete {0}?", routine.name), detail: localize('actionPlatform.routines.deleteDetail', "The routine and its schedule are removed. Its tasks stay in Tasks."), primaryButton: localize('actionPlatform.routines.deleteButton', "Delete") });

					if (confirmed) {
						await this.routines.remove(routine.id);
					}
				})
			}),
		];

		const anchor = new StandardMouseEvent(getWindow(this.list), event);

		this.menuService.showContextMenu({ getAnchor: () => anchor, getActions: () => actions });
	}
}

class ActionPlatformRoutinesViewContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformRoutinesView';

	constructor() {
		const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
			id: ROUTINES_VIEW_CONTAINER_ID,
			title: localize2('actionPlatform.routinesContainer', "Routines"),
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [ROUTINES_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
			icon: routinesIcon,
			order: 3
		}, ViewContainerLocation.Sidebar);

		Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([{
			id: ROUTINES_VIEW_ID,
			name: localize2('actionPlatform.routinesView', "Routines"),
			ctorDescriptor: new SyncDescriptor(RoutinesPane),
			containerIcon: routinesIcon,
			canToggleVisibility: false,
			canMoveView: true,
			order: 0
		}], container);
	}
}

registerWorkbenchContribution2(ActionPlatformRoutinesViewContribution.ID, ActionPlatformRoutinesViewContribution, WorkbenchPhase.AfterRestored);

const category = localize2('actionPlatform.category', "Action Platform");

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ACTION_PLATFORM_OPEN_ROUTINES_COMMAND, title: localize2('actionPlatform.openRoutines', "Open Routines"), category, f1: true, icon: Codicon.history });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IViewsService).openView(ROUTINES_VIEW_ID, true);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'actionPlatform.routines.new',
			title: localize2('actionPlatform.routines.newTitle', "New Routine"),
			category,
			f1: true,
			icon: Codicon.add,
			menu: { id: MenuId.ViewTitle, when: ContextKeyExpr.equals('view', ROUTINES_VIEW_ID), group: 'navigation', order: 0 }
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(ICommandService).executeCommand(ACTION_PLATFORM_OPEN_ROUTINE_COMMAND, 'new');
	}
});
