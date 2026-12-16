/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformRoutines.css';
import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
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
import { RoutineFilter, routineMatchesFilter, routineStatus, ROUTINE_FILTERS } from '../common/actionPlatformRoutines.js';
import { filterLabel, nextRunLabel, scheduleLabel } from './actionPlatformRoutineParts.js';
import { ActionPlatformRoutineInput, ACTION_PLATFORM_OPEN_ROUTINE_COMMAND } from './actionPlatformRoutinesEditor.js';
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
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		const root = append(container, $('.ap-rt.ap-rt-side'));

		append(root, $('.ap-rt-intro')).textContent = localize('actionPlatform.routines.intro', "Scheduled prompts. Each run is a task that decides, implements and reports on its own.");
		this.chips = append(root, $('.ap-rt-chips'));
		this.list = append(root, $('.ap-rt-list'));
		this.list.setAttribute('role', 'listbox');
		this.list.setAttribute('aria-label', localize('actionPlatform.routines.listLabel', "Routines"));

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

		this.renderStore.value = store;
		clearNode(chips);
		clearNode(list);

		for (const filter of ROUTINE_FILTERS) {
			const count = all.filter(entry => routineMatchesFilter(entry.status, filter)).length;
			const chip = append(chips, $(`button.ap-rt-chip${filter === this.filter ? '.selected' : ''}`)) as HTMLButtonElement;

			chip.textContent = `${filterLabel(filter)} · ${count}`;
			store.add(addDisposableListener(chip, EventType.CLICK, () => {
				this.filter = filter;
				this.refresh();
			}));
		}

		const shown = all.filter(entry => routineMatchesFilter(entry.status, this.filter));

		if (!shown.length) {
			append(list, $('.ap-rt-empty')).textContent = all.length ? localize('actionPlatform.routines.noMatch', "No routines in this filter.") : localize('actionPlatform.routines.none', "No routines yet. Use New Routine to schedule your first.");
		}

		for (const { routine, status } of shown) {
			const row = append(list, $(`button.ap-rt-row${routine.id === active ? '.selected' : ''}`)) as HTMLButtonElement;
			const head = append(row, $('.ap-rt-row-head'));

			append(head, $(`span.ap-rt-dot.${status}`));
			append(head, $('span.ap-rt-row-title')).textContent = routine.name;
			append(row, $('.ap-rt-row-meta')).textContent = `${scheduleLabel(routine.cron)} · ${nextRunLabel(routine, status)}`;
			append(row, $('.ap-rt-row-meta')).textContent = routine.appKeys.map(key => key.split('/').pop()).join(', ');
			row.setAttribute('role', 'option');
			row.setAttribute('aria-selected', String(routine.id === active));
			store.add(addDisposableListener(row, EventType.CLICK, () => this.editorService.openEditor(new ActionPlatformRoutineInput(routine.id, routine.name), { pinned: true })));
		}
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
