/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformWorkspaces.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType, getActiveElement, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { IAction, toAction } from '../../../../base/common/actions.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorExtensions, EditorInputCapabilities, GroupModelChangeKind, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { ActionPlatformCommands } from '../common/actionPlatform.js';
import { ActionPlatformWorkspaceSettings, AppSyncStatus } from '../common/actionPlatformWorkspaces.js';
import {
	AppAction,
	appAction,
	clonedCount,
	matchesFilter,
	organizationRootLabel,
	SelectionState,
	selectionState,
	syncProgress,
	toggledSelection,
	WorkspaceFilter,
} from '../common/actionPlatformWorkspacesPage.js';
import { ACTION_PLATFORM_OPEN_APP_COMMAND } from './actionPlatformAppEditor.js';
import { IActionPlatformSession } from './actionPlatformAuthenticationProvider.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp, IWorkspaceOrganization, IWorkspaceProject } from './actionPlatformWorkspaces.js';
import {
	ACTION_PLATFORM_VIEW_CONTAINER_ID,
	ACTION_PLATFORM_WORKSPACES_VIEW_ID,
	ActionPlatformWorkspaceCommands,
	appHandle,
	statusLabel,
} from './actionPlatformWorkspacesView.js';

export const ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND = 'actionPlatform.openWorkspaces';

const workspacesEditorIcon = registerIcon('action-platform-workspaces-editor-icon', Codicon.rocket, localize('actionPlatform.workspacesEditorIcon', "Icon of the Action Platform Workspaces editor."));

const enum PageTab {
	Projects = 'projects',
	Settings = 'settings',
}

export class ActionPlatformWorkspacesInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformWorkspaces';

	readonly resource = undefined;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformWorkspacesInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof ActionPlatformWorkspacesInput;
	}

	override getName(): string {
		return localize('actionPlatform.workspacesEditorName', "Action Platform Workspaces");
	}

	override getIcon(): ThemeIcon {
		return workspacesEditorIcon;
	}

	override async resolve(): Promise<null> {
		return null;
	}
}

interface ISettingRow {
	readonly key: ActionPlatformWorkspaceSettings;
	readonly title: string;
	readonly text: string;
}

const enum RowKind {
	Project = 'project',
	App = 'app',
}

interface IRowModel {
	readonly kind: RowKind;
	readonly projectId: string;
	readonly expanded?: boolean;
	select(): void;
	activate(): void;
	expand?(expanded: boolean): void;
	menu(anchor: HTMLElement | StandardMouseEvent): void;
}

interface IPrimaryAction {
	readonly label: string;
	readonly title?: string;
	readonly icon: ThemeIcon;
	readonly disabled: boolean;
	run(): void;
}

const statusIcons: Record<AppSyncStatus, ThemeIcon> = {
	[AppSyncStatus.Synced]: Codicon.check,
	[AppSyncStatus.Behind]: Codicon.arrowDown,
	[AppSyncStatus.NotCloned]: Codicon.circleOutline,
	[AppSyncStatus.Syncing]: ThemeIcon.modify(Codicon.sync, 'spin'),
};

export class ActionPlatformWorkspacesEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformWorkspaces';

	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private root: HTMLElement | undefined;
	private session: IActionPlatformSession | undefined;
	private tab = PageTab.Projects;
	private query = '';
	private filter = WorkspaceFilter.All;
	private progress: { done: number; total: number } | undefined;
	private listContainer: HTMLElement | undefined;
	private searchInput: HTMLInputElement | undefined;
	private readonly collapsed = new Set<string>();
	private activeRow: string | undefined;
	private pendingReveal: string | undefined;
	private readonly focusTargets = new Map<string, HTMLElement>();
	private readonly rowTargets = new Map<string, HTMLElement>();
	private readonly rowModels = new Map<HTMLElement, IRowModel>();
	private readonly listStore = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
	) {
		super(ActionPlatformWorkspacesEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-workspaces'));
		this.pendingReveal = this.workspaces.focusedProjectId;
		this._register(this.workspaces.onDidFocusProject(id => this.revealProject(id)));
		this._register(this.workspaces.onDidChange(() => this.render()));
		this._register(this.platform.onDidChangeSessions(() => this.loadSession()));
		this._register(this.backend.onDidChange(() => this.render()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('actionPlatform')) {
				this.render();
			}
		}));
		this.loadSession();
	}

	override async setInput(input: ActionPlatformWorkspacesInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.render();
	}

	override layout(dimension: Dimension): void {
		if (!this.root) {
			return;
		}

		this.root.style.height = `${dimension.height}px`;
	}

	override focus(): void {
		super.focus();

		const target = this.focusTargets.get('search') ?? this.focusTargets.values().next().value;

		target?.focus();
	}

	private get connected(): boolean {
		return this.backend.mode === 'local' || !!this.session;
	}

	private async loadSession(): Promise<void> {
		this.session = await this.platform.session();
		this.render();
	}

	private get organizations(): readonly IWorkspaceOrganization[] {
		return this.workspaces.organizations;
	}

	private get current(): IWorkspaceOrganization | undefined {
		return this.organizations.find(o => o.organization.id === this.workspaces.selectedOrganizationId) ?? this.organizations[0];
	}

	private revealProject(id: string): void {
		this.pendingReveal = id;
		this.tab = PageTab.Projects;
		this.query = '';
		this.filter = WorkspaceFilter.All;
	}

	private render(): void {
		if (!this.root) {
			return;
		}

		const focused = getActiveElement();
		const focusId = isHTMLElement(focused) && this.root.contains(focused) ? focused.dataset.focus : undefined;
		const selection = focusId === 'search' && this.searchInput ? [this.searchInput.selectionStart, this.searchInput.selectionEnd] as const : undefined;
		const scrollTop = this.root.scrollTop;
		const store = new DisposableStore();

		this.renderStore.value = store;
		this.listContainer = undefined;
		this.searchInput = undefined;
		this.focusTargets.clear();
		this.rowTargets.clear();
		clearNode(this.root);
		this.renderStrip(this.root);

		const body = append(this.root, $('.ap-ws-body'));
		const organization = this.current;

		if (!this.connected || !organization) {
			this.renderEmptyMain(body, store);
		} else {
			this.renderMain(body, organization, store);
		}

		this.root.scrollTop = scrollTop;

		if (this.pendingReveal) {
			this.revealPending();
		}

		if (focusId) {
			const target = this.focusTargets.get(focusId) ?? this.rowTargets.get(focusId);

			target?.focus({ preventScroll: true });

			const input = this.currentSearch();

			if (selection && input && focusId === 'search') {
				input.setSelectionRange(selection[0], selection[1]);
			}
		}
	}

	private currentSearch(): HTMLInputElement | undefined {
		return this.searchInput;
	}

	private revealPending(): void {
		const id = this.pendingReveal;

		this.pendingReveal = undefined;

		const row = id ? this.rowTargets.get(`row:p:${id}`) : undefined;

		row?.scrollIntoView({ block: 'start' });
	}

	private renderStrip(container: HTMLElement): void {
		const strip = append(container, $('.ap-ws-strip'));
		const dot = append(strip, $('span.ap-ws-dot'));

		dot.classList.toggle('off', !this.connected);

		if (this.backend.mode === 'local') {
			append(strip, $('span.ap-ws-strip-text')).textContent = localize('actionPlatform.ws.localMode', "Local mode, no Action Platform server");
		} else if (this.session) {
			const who = append(strip, $('span.ap-ws-strip-text'));

			who.append(localize('actionPlatform.ws.signedInAs', "Signed in as "));
			append(who, $('b')).textContent = this.session.account.label;
			append(strip, $('span.ap-ws-strip-divider'));
			append(strip, $('span.ap-ws-muted.ap-ws-strip-text')).textContent = this.session.server.replace(/^https?:\/\//, '');
		} else {
			append(strip, $('span.ap-ws-strip-text')).textContent = localize('actionPlatform.ws.signedOut', "Not signed in");
		}

		append(strip, $('span.ap-ws-muted.ap-ws-end.ap-ws-strip-text')).textContent = localize('actionPlatform.ws.brand', "Action Studio · Workspaces");
	}

	private renderEmptyMain(container: HTMLElement, store: DisposableStore): void {
		const main = append(container, $('.ap-ws-main'));
		const empty = append(main, $('.ap-ws-empty'));

		if (this.backend.mode === 'local' && !this.workspaces.loading && !this.workspaces.apps().length) {
			append(empty, $('div')).textContent = localize('actionPlatform.ws.localEmpty', "Add the folders of your repositories to work with them locally.");
			this.button(append(empty, $('.ap-ws-empty-actions')), '.ap-ws-btn.primary', 'addFolder', store, () => this.commandService.executeCommand(ActionPlatformCommands.AddLocalFolder)).textContent = localize('actionPlatform.ws.addFolder', "Add Local Folder");

			return;
		}

		if (!this.connected) {
			append(empty, $('div')).textContent = localize('actionPlatform.ws.signInText', "Sign in to see the organizations, projects and apps you can work on.");
			this.button(append(empty, $('.ap-ws-empty-actions')), '.ap-ws-btn.primary', 'signIn', store, () => this.commandService.executeCommand(ActionPlatformCommands.ShowWelcome)).textContent = localize('actionPlatform.ws.signIn', "Sign In");

			return;
		}

		empty.textContent = this.workspaces.loading
			? localize('actionPlatform.ws.loading', "Loading organizations...")
			: this.workspaces.error ?? localize('actionPlatform.ws.noOrganizations', "No organizations are available to this account.");
	}

	private renderMain(container: HTMLElement, organization: IWorkspaceOrganization, store: DisposableStore): void {
		const main = append(container, $('.ap-ws-main'));
		const apps = organization.projects.flatMap(p => p.apps);
		const selected = apps.filter(app => this.workspaces.isSelected(app.key));
		const cloned = clonedCount(apps.map(app => this.pageApp(app)));
		const header = append(main, $('.ap-ws-header'));
		const title = append(header, $('.ap-ws-title-block'));

		append(title, $('.ap-ws-title')).textContent = organization.organization.name;
		append(title, $('.ap-ws-summary')).textContent = localize('actionPlatform.ws.summary', "{0} projects · {1} apps · {2} cloned on this machine", organization.projects.length, apps.length, cloned);

		const actions = append(header, $('.ap-ws-header-actions'));
		const clear = this.button(actions, '.ap-ws-btn', 'clearSelection', store, () => this.workspaces.setSelected(selected.map(app => app.key), false));

		clear.textContent = localize('actionPlatform.ws.clearSelection', "Clear selection");
		clear.disabled = !selected.length;

		const sync = this.button(actions, '.ap-ws-btn.primary', 'sync', store, () => this.syncApps(selected));

		sync.textContent = localize('actionPlatform.ws.syncSelected', "Sync {0} selected", selected.length);
		sync.disabled = !selected.length || !!this.progress || !this.platform.supportsGit;

		const openAll = this.button(actions, '.ap-ws-btn', 'openAll', store, () => this.workspaces.openOrganization(organization, false));

		openAll.textContent = localize('actionPlatform.ws.openAllProjects', "Open all projects");
		openAll.title = localize('actionPlatform.ws.openAllProjectsTitle', "Open every cloned app of {0} in one workspace", organization.organization.name);
		openAll.disabled = !apps.some(app => this.workspaces.isCloned(app));

		if (organization.error) {
			const error = append(main, $('.ap-ws-error'));

			error.setAttribute('role', 'alert');
			error.textContent = organization.error;
		}

		if (this.progress) {
			const card = append(main, $('.ap-ws-progress'));
			const row = append(card, $('.ap-ws-progress-row'));
			const percent = syncProgress(this.progress.done, this.progress.total);

			card.setAttribute('role', 'status');
			append(row, $('span')).textContent = localize('actionPlatform.ws.syncing', "Syncing {0} of {1} selected apps", Math.min(this.progress.done + 1, this.progress.total), this.progress.total);
			append(row, $('span.ap-ws-progress-value')).textContent = `${percent}%`;

			const track = append(card, $('.ap-ws-track'));
			const bar = append(track, $('.ap-ws-bar'));

			bar.style.width = `${percent}%`;
		}

		const tabs = append(main, $('.ap-ws-tabs'));

		tabs.setAttribute('role', 'tablist');
		this.tabButton(tabs, PageTab.Projects, localize('actionPlatform.ws.tabProjects', "Projects and apps"), store);
		this.tabButton(tabs, PageTab.Settings, localize('actionPlatform.ws.tabSettings', "Workspace settings"), store);

		const panel = append(main, $('.ap-ws-panel'));

		panel.setAttribute('role', 'tabpanel');

		if (this.tab === PageTab.Projects) {
			this.renderProjects(panel, organization, store);
		} else {
			this.renderSettings(panel, organization, store);
		}
	}

	private tabButton(container: HTMLElement, tab: PageTab, label: string, store: DisposableStore): void {
		const button = this.button(container, `.ap-ws-tab${this.tab === tab ? '.active' : ''}`, `tab:${tab}`, store, () => {
			this.tab = tab;
			this.render();
		});

		button.textContent = label;
		button.setAttribute('role', 'tab');
		button.setAttribute('aria-selected', String(this.tab === tab));
	}

	private renderProjects(container: HTMLElement, organization: IWorkspaceOrganization, store: DisposableStore): void {
		const bar = append(container, $('.ap-ws-filters'));
		const field = append(bar, $('.ap-ws-search-field'));
		const label = append(field, $<HTMLLabelElement>('label.ap-ws-visually-hidden'));

		append(field, $('span.codicon.codicon-search'));

		const input = append(field, $<HTMLInputElement>('input.ap-ws-search'));

		label.htmlFor = 'ap-ws-search';
		label.textContent = localize('actionPlatform.ws.searchLabel', "Search apps");
		input.id = 'ap-ws-search';
		input.dataset.focus = 'search';
		this.searchInput = input;
		this.focusTargets.set('search', input);
		input.value = this.query;
		input.placeholder = localize('actionPlatform.ws.searchPlaceholder', "Search projects and apps...");
		store.add(addDisposableListener(input, EventType.INPUT, () => {
			this.query = input.value;
			this.renderList(organization);
		}));

		const chips = append(bar, $('.ap-ws-chips'));

		chips.setAttribute('role', 'group');
		chips.setAttribute('aria-label', localize('actionPlatform.ws.filterGroup', "Filter apps"));

		const filters: [WorkspaceFilter, string][] = [
			[WorkspaceFilter.All, localize('actionPlatform.ws.filterAll', "All")],
			[WorkspaceFilter.Cloned, localize('actionPlatform.ws.filterCloned', "Cloned")],
			[WorkspaceFilter.NotCloned, localize('actionPlatform.ws.filterNotCloned', "Not cloned")],
			[WorkspaceFilter.Behind, localize('actionPlatform.ws.filterBehind', "Behind")],
		];

		for (const [filter, text] of filters) {
			const pill = this.button(chips, `.ap-ws-filter${this.filter === filter ? '.active' : ''}`, `filter:${filter}`, store, () => {
				this.filter = filter;
				this.render();
			});

			pill.textContent = text;
			pill.setAttribute('aria-pressed', String(this.filter === filter));
		}

		const everyExpanded = organization.projects.every(project => !this.collapsed.has(project.project.id));
		const toggle = this.button(bar, '.ap-ws-btn.ap-ws-btn-small.ap-ws-expand', 'expandAll', store, () => {
			this.collapsed.clear();

			if (everyExpanded) {
				for (const project of organization.projects) {
					this.collapsed.add(project.project.id);
				}
			}

			this.render();
		});

		append(toggle, $(`span.codicon.codicon-${everyExpanded ? 'collapse-all' : 'expand-all'}`));
		append(toggle, $('span')).textContent = everyExpanded ? localize('actionPlatform.ws.collapseAll', "Collapse all") : localize('actionPlatform.ws.expandAll', "Expand all");
		toggle.disabled = !organization.projects.length;

		this.listContainer = append(container, $('.ap-ws-table'));
		this.listContainer.setAttribute('role', 'treegrid');
		this.listContainer.setAttribute('aria-multiselectable', 'true');
		this.listContainer.setAttribute('aria-label', localize('actionPlatform.ws.tableLabel', "Projects and apps"));
		this.renderList(organization);
	}

	private repoPath(app: IWorkspaceApp): string {
		return `${app.project.slug || app.project.name}/${app.app.name}`;
	}

	private matches(app: IWorkspaceApp, status: AppSyncStatus): boolean {
		const needle = this.query.trim().toLowerCase();

		return matchesFilter(status, this.filter) && (!needle || app.app.name.toLowerCase().includes(needle) || app.project.name.toLowerCase().includes(needle) || this.repoPath(app).toLowerCase().includes(needle));
	}

	private renderList(organization: IWorkspaceOrganization): void {
		const table = this.listContainer;

		if (!table) {
			return;
		}

		const store = new DisposableStore();
		const searching = !!this.query.trim();
		const groups = organization.projects
			.map(project => ({ project, apps: project.apps.map(app => ({ app, status: this.workspaces.status(app.key) })).filter(entry => this.matches(entry.app, entry.status)) }))
			.filter(group => group.apps.length);

		this.listStore.value = store;
		this.rowTargets.clear();
		this.rowModels.clear();
		clearNode(table);

		if (!groups.length) {
			append(table, $('.ap-ws-empty')).textContent = localize('actionPlatform.ws.noMatch', "No apps match this filter.");

			return;
		}

		this.renderHead(table, groups.flatMap(group => group.apps.map(entry => entry.app.key)), organization, store);

		for (const group of groups) {
			const expanded = searching || !this.collapsed.has(group.project.project.id);
			const section = append(table, $('.ap-ws-group'));

			section.setAttribute('role', 'rowgroup');
			this.renderProjectRow(section, group.project, group.apps.map(entry => entry.app.key), expanded, store);

			if (expanded) {
				for (const entry of group.apps) {
					this.renderRow(section, entry.app, entry.status, store);
				}
			}
		}

		const rows = [...this.rowTargets.values()];
		const active = rows.find(row => row.dataset.focus === this.activeRow) ?? rows[0];

		if (active) {
			active.tabIndex = 0;
		}

		store.add(addDisposableListener(table, EventType.FOCUS_IN, e => {
			const row = isHTMLElement(e.target) ? e.target.closest<HTMLElement>('.ap-ws-row[data-row]') : null;

			if (row && row !== active) {
				for (const other of rows) {
					other.tabIndex = other === row ? 0 : -1;
				}
			}

			this.activeRow = row?.dataset.focus ?? this.activeRow;
		}));
		store.add(addDisposableListener(table, EventType.KEY_DOWN, e => this.onKeyDown(new StandardKeyboardEvent(e), rows)));
		store.add(addDisposableListener(table, EventType.CONTEXT_MENU, e => {
			const row = isHTMLElement(e.target) ? e.target.closest<HTMLElement>('.ap-ws-row[data-row]') : null;
			const model = row ? this.rowModels.get(row) : undefined;

			if (model) {
				e.preventDefault();
				model.menu(new StandardMouseEvent(getWindow(table), e));
			}
		}));
	}

	private onKeyDown(event: StandardKeyboardEvent, rows: readonly HTMLElement[]): void {
		const target = event.target;
		const row = target.closest<HTMLElement>('.ap-ws-row[data-row]');
		const model = row ? this.rowModels.get(row) : undefined;

		if (!row || !model) {
			return;
		}

		const index = rows.indexOf(row);
		const move = (to: number) => {
			rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus();
			event.preventDefault();
		};

		switch (event.keyCode) {
			case KeyCode.DownArrow: return move(index + 1);
			case KeyCode.UpArrow: return move(index - 1);
			case KeyCode.Home: return move(0);
			case KeyCode.End: return move(rows.length - 1);
			case KeyCode.RightArrow:
				if (model.kind === RowKind.Project && model.expanded === false) {
					model.expand?.(true);
				} else {
					move(index + 1);
				}

				event.preventDefault();

				return;
			case KeyCode.LeftArrow:
				if (model.kind === RowKind.Project && model.expanded) {
					model.expand?.(false);
				} else if (model.kind === RowKind.App) {
					move(rows.findIndex(candidate => this.rowModels.get(candidate)?.kind === RowKind.Project && this.rowModels.get(candidate)?.projectId === model.projectId));
				}

				event.preventDefault();

				return;
		}

		if (target !== row) {
			return;
		}

		if (event.keyCode === KeyCode.Space) {
			event.preventDefault();
			model.select();
		} else if (event.keyCode === KeyCode.Enter) {
			event.preventDefault();
			model.activate();
		} else if (event.keyCode === KeyCode.ContextMenu || (event.shiftKey && event.keyCode === KeyCode.F10)) {
			event.preventDefault();
			model.menu(row);
		}
	}

	private renderHead(table: HTMLElement, keys: readonly string[], organization: IWorkspaceOrganization, store: DisposableStore): void {
		const head = append(table, $('.ap-ws-row.ap-ws-head'));
		const state = selectionState(keys, key => this.workspaces.isSelected(key));
		const selected = organization.projects.flatMap(project => project.apps).filter(app => this.workspaces.isSelected(app.key)).length;

		head.setAttribute('role', 'row');
		this.checkbox(append(head, $('.ap-ws-cell.ap-ws-cell-box')), state, 'selectAll', localize('actionPlatform.ws.selectAllApps', "Select all apps"), store, () => this.workspaces.setSelected(keys, toggledSelection(state)));
		this.columnHeader(append(head, $('.ap-ws-cell.ap-ws-col-app'))).textContent = localize('actionPlatform.ws.colApp', "App");
		this.columnHeader(append(head, $('.ap-ws-cell.ap-ws-col-branch'))).textContent = localize('actionPlatform.ws.colBranch', "Branch");
		this.columnHeader(append(head, $('.ap-ws-cell.ap-ws-col-status'))).textContent = localize('actionPlatform.ws.colStatus', "Status");
		this.columnHeader(append(head, $('.ap-ws-cell.ap-ws-col-when'))).textContent = localize('actionPlatform.ws.colLastSync', "Last sync");
		this.columnHeader(append(head, $('.ap-ws-cell.ap-ws-col-actions'))).textContent = selected ? localize('actionPlatform.ws.selectedTotal', "{0} selected", selected) : '';

	}

	private columnHeader(cell: HTMLElement): HTMLElement {
		cell.setAttribute('role', 'columnheader');

		return cell;
	}

	private registerRow(row: HTMLElement, focusId: string, model: IRowModel, store: DisposableStore): void {
		row.dataset.row = model.kind;
		row.dataset.focus = focusId;
		row.tabIndex = -1;
		this.rowTargets.set(focusId, row);
		this.rowModels.set(row, model);
	}

	private renderProjectRow(section: HTMLElement, project: IWorkspaceProject, keys: readonly string[], expanded: boolean, store: DisposableStore): void {
		const id = project.project.id;
		const state = selectionState(keys, key => this.workspaces.isSelected(key));
		const row = append(section, $('.ap-ws-row.ap-ws-project-row'));
		const expand = (value: boolean) => {
			if (value) {
				this.collapsed.delete(id);
			} else {
				this.collapsed.add(id);
			}

			this.render();
		};
		const arg = (newWindow: boolean) => () => this.workspaces.openProject(project, newWindow);
		const hasCloned = project.apps.some(app => this.workspaces.isCloned(app));
		const menu = (anchor: HTMLElement | StandardMouseEvent) => this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => [
				toAction({ id: 'actionPlatform.ws.project.open', label: localize('actionPlatform.ws.openProject', "Open Project"), enabled: hasCloned, run: arg(false) }),
				toAction({ id: 'actionPlatform.ws.project.openNewWindow', label: localize('actionPlatform.ws.openInNewWindow', "Open in New Window"), enabled: hasCloned, run: arg(true) }),
				toAction({ id: 'actionPlatform.ws.project.select', label: state === SelectionState.All ? localize('actionPlatform.ws.deselectProject', "Deselect All Apps") : localize('actionPlatform.ws.selectProjectApps', "Select All Apps"), run: () => this.workspaces.setSelected(keys, toggledSelection(state)) }),
				toAction({ id: 'actionPlatform.ws.project.toggle', label: expanded ? localize('actionPlatform.ws.collapse', "Collapse") : localize('actionPlatform.ws.expand', "Expand"), run: () => expand(!expanded) }),
			]
		});

		row.setAttribute('role', 'row');
		row.setAttribute('aria-level', '1');
		row.setAttribute('aria-expanded', String(expanded));
		row.classList.toggle('ap-ws-focused', this.workspaces.focusedProjectId === id);
		this.registerRow(row, `row:p:${id}`, { kind: RowKind.Project, projectId: id, expanded, select: () => this.workspaces.setSelected(keys, toggledSelection(state)), activate: () => expand(!expanded), expand, menu }, store);
		store.add(addDisposableListener(row, EventType.CLICK, () => expand(!expanded)));

		const box = this.checkbox(append(row, $('.ap-ws-cell.ap-ws-cell-box')), state, `project:${id}`, localize('actionPlatform.ws.selectProject', "Select all apps in {0}", project.project.name), store, () => this.workspaces.setSelected(keys, toggledSelection(state)));

		box.tabIndex = -1;

		const main = append(row, $('.ap-ws-cell.ap-ws-project-main'));

		append(main, $(`span.ap-ws-chevron.codicon.codicon-chevron-${expanded ? 'down' : 'right'}`));
		append(main, $('span.ap-ws-project-icon.codicon.codicon-folder'));
		append(main, $('span.ap-ws-project-name')).textContent = project.project.name;
		append(main, $('span.ap-ws-project-meta')).textContent = [project.project.team?.name, localize('actionPlatform.ws.appCount', "{0} apps", project.apps.length)].filter(Boolean).join(' · ');

		const actions = append(row, $('.ap-ws-cell.ap-ws-col-actions'));
		const open = this.button(actions, '.ap-ws-btn.ap-ws-btn-small', `openProject:${id}`, store, arg(false));

		append(open, $('span.codicon.codicon-folder-opened'));
		append(open, $('span.ap-ws-btn-label')).textContent = localize('actionPlatform.ws.openProjectShort', "Open");
		open.title = localize('actionPlatform.ws.openProjectTitle', "Open the {0} workspace", project.project.name);
		open.disabled = !hasCloned;
		open.tabIndex = -1;
		this.moreButton(actions, `projectMore:${id}`, localize('actionPlatform.ws.moreProject', "More actions for {0}", project.project.name), store, menu);
	}

	private renderRow(section: HTMLElement, app: IWorkspaceApp, status: AppSyncStatus, store: DisposableStore): void {
		const picked = this.workspaces.isSelected(app.key);
		const row = append(section, $(`.ap-ws-row.ap-ws-app-row${picked ? '.picked' : ''}${status === AppSyncStatus.Syncing ? '.syncing' : ''}`));
		const git = this.workspaces.git(app.key);
		const last = this.workspaces.lastSync(app.key);
		const primary = this.primary(app, status);
		const details = () => this.commandService.executeCommand(ACTION_PLATFORM_OPEN_APP_COMMAND, app.key);
		const menu = (anchor: HTMLElement | StandardMouseEvent) => this.contextMenuService.showContextMenu({ getAnchor: () => anchor, getActions: () => this.appMenu(app, status, primary, details) });
		const select = () => this.workspaces.setSelected([app.key], !picked);

		row.setAttribute('role', 'row');
		row.setAttribute('aria-level', '2');
		row.setAttribute('aria-selected', String(picked));
		this.registerRow(row, `row:a:${app.key}`, { kind: RowKind.App, projectId: app.project.id, select, activate: () => primary.disabled ? undefined : primary.run(), menu }, store);

		const box = this.checkbox(append(row, $('.ap-ws-cell.ap-ws-cell-box')), picked ? SelectionState.All : SelectionState.None, `app:${app.key}`, localize('actionPlatform.ws.selectApp', "Select {0}", app.app.name), store, select);

		box.tabIndex = -1;

		const name = append(row, $('.ap-ws-cell.ap-ws-cell-name'));

		append(name, $('span.ap-ws-app-icon.codicon.codicon-package'));

		const text = append(name, $('.ap-ws-name-text'));
		const link = this.button(text, '.ap-ws-app-name', `details:${app.key}`, store, details);

		link.textContent = app.app.name;
		link.title = localize('actionPlatform.ws.details', "Details of {0}: pipelines, deployments, releases and context", app.app.name);
		link.tabIndex = -1;
		append(text, $('.ap-ws-app-repo.ap-ws-mono')).textContent = this.repoPath(app);

		const branch = append(row, $('.ap-ws-cell.ap-ws-col-branch.ap-ws-mono'));

		branch.textContent = git?.branch ?? '-';
		branch.title = git?.branch ?? '';

		const badge = append(append(row, $('.ap-ws-cell.ap-ws-col-status')), $(`span.ap-ws-badge.${status}`));

		this.icon(badge, statusIcons[status]);
		append(badge, $('span.ap-ws-badge-label')).textContent = status === AppSyncStatus.Syncing ? localize('actionPlatform.ws.statusSyncing', "Syncing...") : statusLabel(status);
		append(row, $('.ap-ws-cell.ap-ws-col-when')).textContent = last ? fromNow(last, true) : localize('actionPlatform.ws.never', "Never");

		const actions = append(row, $('.ap-ws-cell.ap-ws-col-actions'));
		const action = this.button(actions, '.ap-ws-action', `action:${app.key}`, store, () => primary.run());

		this.icon(action, primary.icon);
		append(action, $('span.ap-ws-btn-label')).textContent = primary.label;
		action.disabled = primary.disabled;
		action.title = primary.title ?? '';
		action.tabIndex = -1;
		this.moreButton(actions, `more:${app.key}`, localize('actionPlatform.ws.moreApp', "More actions for {0}", app.app.name), store, menu);
	}

	private icon(container: HTMLElement, icon: ThemeIcon): void {
		append(container, $('span')).className = ThemeIcon.asClassName(icon);
	}

	private moreButton(container: HTMLElement, focusId: string, label: string, store: DisposableStore, menu: (anchor: HTMLElement) => void): void {
		const more = this.button(container, '.ap-ws-icon-btn', focusId, store, () => menu(more));

		more.setAttribute('aria-label', label);
		more.setAttribute('aria-haspopup', 'menu');
		more.title = label;
		more.tabIndex = -1;
		append(more, $('span.codicon.codicon-ellipsis'));
	}

	private primary(app: IWorkspaceApp, status: AppSyncStatus): IPrimaryAction {
		const action = appAction(status);
		const git = this.platform.supportsGit;
		const arg = { $treeViewId: ACTION_PLATFORM_WORKSPACES_VIEW_ID, $treeItemHandle: appHandle(app) };

		switch (action) {
			case AppAction.Open: {
				const multiRoot = this.configurationService.getValue<boolean>(ActionPlatformWorkspaceSettings.MultiRoot) !== false;

				return {
					label: localize('actionPlatform.ws.open', "Open"),
					title: multiRoot ? localize('actionPlatform.ws.openProjectWorkspace', "Open Project Workspace") : localize('actionPlatform.ws.openHere', "Open in This Window"),
					icon: Codicon.linkExternal,
					disabled: false,
					run: () => this.commandService.executeCommand(ActionPlatformWorkspaceCommands.Open, arg)
				};
			}
			case AppAction.Pull:
				return { label: localize('actionPlatform.ws.pull', "Pull"), icon: Codicon.cloudDownload, disabled: !git, run: () => this.workspaces.pull([app]) };
			case AppAction.Clone:
				return { label: localize('actionPlatform.ws.clone', "Clone"), icon: Codicon.repoClone, disabled: !git, run: () => this.workspaces.clone(app) };
			case AppAction.Busy:
				return { label: localize('actionPlatform.ws.busy', "Syncing {0}", app.app.name), icon: ThemeIcon.modify(Codicon.sync, 'spin'), disabled: true, run: () => undefined };
		}
	}

	private appMenu(app: IWorkspaceApp, status: AppSyncStatus, primary: IPrimaryAction, details: () => void): IAction[] {
		const arg = { $treeViewId: ACTION_PLATFORM_WORKSPACES_VIEW_ID, $treeItemHandle: appHandle(app) };
		const cloned = status === AppSyncStatus.Synced || status === AppSyncStatus.Behind;
		const actions: IAction[] = [];

		if (cloned) {
			actions.push(
				toAction({ id: ActionPlatformWorkspaceCommands.Open, label: localize('actionPlatform.ws.openProjectWorkspace', "Open Project Workspace"), run: () => this.commandService.executeCommand(ActionPlatformWorkspaceCommands.Open, arg) }),
				toAction({ id: ActionPlatformWorkspaceCommands.OpenInNewWindow, label: localize('actionPlatform.ws.openInNewWindow', "Open in New Window"), run: () => this.commandService.executeCommand(ActionPlatformWorkspaceCommands.OpenInNewWindow, arg) }),
			);
		}

		if (appAction(status) === AppAction.Pull || appAction(status) === AppAction.Clone) {
			actions.push(toAction({ id: 'actionPlatform.ws.app.primary', label: primary.label, enabled: !primary.disabled, run: () => primary.run() }));
		}

		actions.push(toAction({ id: 'actionPlatform.ws.app.details', label: localize('actionPlatform.ws.detailsLabel', "Details"), run: details }));

		return actions;
	}

	private renderSettings(container: HTMLElement, organization: IWorkspaceOrganization, store: DisposableStore): void {
		const column = append(container, $('.ap-ws-settings'));
		const location = append(column, $('.ap-ws-card.ap-ws-pad'));

		append(location, $('.ap-ws-label')).textContent = localize('actionPlatform.ws.location', "Location");
		append(location, $('.ap-ws-location.ap-ws-mono')).textContent = this.rootLabel(organization);
		append(location, $('.ap-ws-note')).textContent = localize('actionPlatform.ws.locationNote', "One folder per organization. Each app is cloned into project/app.");

		const rows: ISettingRow[] = [
			{ key: ActionPlatformWorkspaceSettings.SyncOnOpen, title: localize('actionPlatform.ws.syncOnOpen', "Sync on open"), text: localize('actionPlatform.ws.syncOnOpenText', "Pull every cloned app when Action Studio starts or you switch organization.") },
			{ key: ActionPlatformWorkspaceSettings.MultiRoot, title: localize('actionPlatform.ws.multiRoot', "Open as multi-root workspace"), text: localize('actionPlatform.ws.multiRootText', "Apps open in the saved workspace of their project, named organization · project.") },
			{ key: ActionPlatformWorkspaceSettings.SyncNewApps, title: localize('actionPlatform.ws.newApps', "Clone new apps automatically"), text: localize('actionPlatform.ws.newAppsText', "When someone adds an app to a selected project, clone it here too.") },
			{ key: ActionPlatformWorkspaceSettings.IncludeArchived, title: localize('actionPlatform.ws.archived', "Include archived apps"), text: localize('actionPlatform.ws.archivedText', "Show apps that are archived on the platform.") },
		];

		for (const row of rows) {
			const card = append(column, $('.ap-ws-card.ap-ws-setting'));
			const text = append(card, $('.ap-ws-setting-text'));
			const on = !!this.configurationService.getValue<boolean>(row.key);

			append(text, $('.ap-ws-setting-title')).textContent = row.title;
			append(text, $('.ap-ws-setting-desc')).textContent = row.text;

			const toggle = this.button(card, `.ap-ws-switch${on ? '.on' : ''}`, `setting:${row.key}`, store, () => this.configurationService.updateValue(row.key, !on));

			toggle.setAttribute('role', 'switch');
			toggle.setAttribute('aria-checked', String(on));
			toggle.setAttribute('aria-label', row.title);
			append(toggle, $('span.ap-ws-knob'));
		}
	}

	private async syncApps(apps: readonly IWorkspaceApp[]): Promise<void> {
		if (this.progress || !apps.length) {
			return;
		}

		this.progress = { done: 0, total: apps.length };
		this.render();

		try {
			await this.workspaces.sync(apps, (done, total) => {
				this.progress = { done, total };
				this.render();
			});
		} finally {
			this.progress = undefined;
			this.render();
		}
	}

	private checkbox(container: HTMLElement, state: SelectionState, focusId: string, label: string, store: DisposableStore, run: () => void): HTMLButtonElement {
		const box = this.button(container, `.ap-ws-check.${state}`, focusId, store, run);

		box.setAttribute('role', 'checkbox');
		box.setAttribute('aria-checked', state === SelectionState.All ? 'true' : state === SelectionState.Some ? 'mixed' : 'false');
		box.setAttribute('aria-label', label);

		if (state !== SelectionState.None) {
			append(box, $(`span.codicon.codicon-${state === SelectionState.All ? 'check' : 'remove'}`));
		}

		return box;
	}

	private button(container: HTMLElement, selector: string, focusId: string, store: DisposableStore, run: () => void): HTMLButtonElement {
		const button = append(container, $<HTMLButtonElement>(`button${selector}`));

		button.type = 'button';
		button.dataset.focus = focusId;
		this.focusTargets.set(focusId, button);
		store.add(addDisposableListener(button, EventType.CLICK, e => {
			e.stopPropagation();
			run();
		}));

		return button;
	}

	private pageApp(app: IWorkspaceApp): { key: string; name: string; status: AppSyncStatus } {
		return { key: app.key, name: app.app.name, status: this.workspaces.status(app.key) };
	}

	private rootLabel(organization: IWorkspaceOrganization): string {
		return organizationRootLabel(this.configurationService.getValue<string>(ActionPlatformWorkspaceSettings.Root), organization.organization);
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformWorkspacesEditor, ActionPlatformWorkspacesEditor.ID, localize('actionPlatform.workspacesEditor', "Action Platform Workspaces")),
	[new SyncDescriptor(ActionPlatformWorkspacesInput)]
);

class ActionPlatformWorkspacesInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(): string {
		return '';
	}

	deserialize(): ActionPlatformWorkspacesInput {
		return new ActionPlatformWorkspacesInput();
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformWorkspacesInput.ID, ActionPlatformWorkspacesInputSerializer);

export function openWorkspacesEditor(editorService: IEditorService, preserveFocus = false): Promise<unknown> {
	return editorService.openEditor(new ActionPlatformWorkspacesInput(), { pinned: true, sticky: true, index: 0, preserveFocus });
}

class ActionPlatformWorkspacesEditorContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformWorkspacesEditor';

	constructor(
		@IActionPlatformService platform: IActionPlatformService,
		@IEditorService editorService: IEditorService,
		@IViewsService viewsService: IViewsService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IActionPlatformBackend backend: IActionPlatformBackend,
	) {
		super();

		const keepPinned = (group: IEditorGroup) => this._register(group.onDidModelChange(e => {
			if (e.kind === GroupModelChangeKind.EDITOR_STICKY && e.editor instanceof ActionPlatformWorkspacesInput && !group.isSticky(e.editor)) {
				group.stickEditor(e.editor);
			}
		}));

		editorGroupsService.groups.forEach(keepPinned);
		this._register(editorGroupsService.onDidAddGroup(keepPinned));

		this._register(viewsService.onDidChangeViewContainerVisibility(e => {
			if (e.id === ACTION_PLATFORM_VIEW_CONTAINER_ID && e.visible) {
				openWorkspacesEditor(editorService, true);
			}
		}));

		const openWhenSignedIn = async () => {
			if (await backend.isConnected()) {
				openWorkspacesEditor(editorService);
			}
		};

		openWhenSignedIn();

		this._register(platform.onDidChangeSessions(() => openWhenSignedIn()));
		this._register(backend.onDidChange(() => openWhenSignedIn()));
	}
}

registerWorkbenchContribution2(ActionPlatformWorkspacesEditorContribution.ID, ActionPlatformWorkspacesEditorContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND,
			title: localize2('actionPlatform.openWorkspaces', "Open Workspaces"),
			category: localize2('actionPlatform.category', "Action Platform"),
			icon: Codicon.layoutPanelLeft,
			f1: true,
			menu: { id: MenuId.ViewTitle, when: ContextKeyExpr.equals('view', ACTION_PLATFORM_WORKSPACES_VIEW_ID), group: 'navigation', order: 0 }
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return openWorkspacesEditor(accessor.get(IEditorService));
	}
});
