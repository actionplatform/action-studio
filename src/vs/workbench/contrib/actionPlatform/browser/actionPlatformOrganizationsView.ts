/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { IListAccessibilityProvider } from '../../../../base/browser/ui/list/listWidget.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { createCommandUri } from '../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ViewPane, IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import {
	Extensions as ViewExtensions,
	IViewContainersRegistry,
	IViewDescriptorService,
	IViewsRegistry,
	ViewContainerLocation,
} from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { initials } from '../common/actionPlatformWorkspacesPage.js';
import './media/actionPlatformWorkspaces.css';
import { ActionPlatformCommands } from '../common/actionPlatform.js';
import { IActionPlatformWorkspaces, IWorkspaceOrganization } from './actionPlatformWorkspaces.js';
import { openWorkspacesEditor } from './actionPlatformWorkspacesEditor.js';

const ORGANIZATIONS_CONTAINER_ID = 'workbench.view.actionPlatformOrganizations';
const ORGANIZATIONS_VIEW_ID = 'actionPlatform.organizations';
const SELECT_ORGANIZATION_COMMAND = 'actionPlatform.organizations.select';

const organizationsIcon = registerIcon('action-platform-organizations-view-icon', Codicon.organization, localize('actionPlatform.organizationsViewIcon', "View icon of the Action Platform organizations view."));

const PROJECT_ROW_HEIGHT = 28;

interface IProjectEntry {
	readonly id: string;
	readonly name: string;
	readonly apps: number;
}

interface IProjectTemplate {
	readonly name: HTMLElement;
	readonly count: HTMLElement;
}

class ProjectDelegate implements IListVirtualDelegate<IProjectEntry> {

	getHeight(): number {
		return PROJECT_ROW_HEIGHT;
	}

	getTemplateId(): string {
		return ProjectRenderer.ID;
	}
}

class ProjectRenderer implements IListRenderer<IProjectEntry, IProjectTemplate> {

	static readonly ID = 'actionPlatform.organizations.project';

	readonly templateId = ProjectRenderer.ID;

	renderTemplate(container: HTMLElement): IProjectTemplate {
		container.classList.add('ap-ws-project-item');
		append(container, $('span.ap-ws-project-glyph.codicon.codicon-folder'));

		return {
			name: append(container, $('span.ap-ws-project-label')),
			count: append(container, $('span.ap-ws-project-count')),
		};
	}

	renderElement(element: IProjectEntry, _index: number, template: IProjectTemplate): void {
		template.name.textContent = element.name;
		template.name.title = element.name;
		template.count.textContent = localize('actionPlatform.organizations.apps', "{0} apps", element.apps);
	}

	disposeTemplate(): void { }
}

class ProjectAccessibility implements IListAccessibilityProvider<IProjectEntry> {

	getWidgetAriaLabel(): string {
		return localize('actionPlatform.organizations.projectsAria', "Projects");
	}

	getAriaLabel(element: IProjectEntry): string {
		return localize('actionPlatform.organizations.projectAria', "{0}, {1} apps", element.name, element.apps);
	}
}

class OrganizationsPane extends ViewPane {

	private list: HTMLElement | undefined;
	private projectsHost: HTMLElement | undefined;
	private projectList: WorkbenchList<IProjectEntry> | undefined;
	private projectListElement: HTMLElement | undefined;
	private sectionHead: HTMLElement | undefined;
	private projects: readonly IProjectEntry[] = [];
	private projectsExpanded = true;
	private lastWidth = 0;
	private updatingSelection = false;
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiation, openerService, themeService, hoverService);

		this._register(this.workspaces.onDidChange(() => this.renderList()));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		const root = append(container, $('.action-platform-workspaces.ap-ws-sidebar'));

		this.list = append(root, $('.ap-ws-rail'));
		this.projectsHost = append(root, $('.ap-ws-projects'));

		this.projectListElement = append(this.projectsHost, $('.ap-ws-project-list'));

		const list = this._register(this.instantiation.createInstance(
			WorkbenchList<IProjectEntry>,
			'ActionPlatformOrganizationProjects',
			this.projectListElement,
			new ProjectDelegate(),
			[new ProjectRenderer()],
			{
				accessibilityProvider: new ProjectAccessibility(),
				identityProvider: { getId: (element: IProjectEntry) => element.id },
				multipleSelectionSupport: false,
				openOnSingleClick: true,
			}
		));

		this.projectList = list;
		this._register(list.onDidOpen(e => {
			if (e.element && !this.updatingSelection) {
				this.workspaces.focusProject(e.element.id);
				openWorkspacesEditor(this.editorService, false);
			}
		}));
		this.renderList();
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);

		this.lastWidth = width;
		this.layoutProjects();
	}

	private layoutProjects(): void {
		if (!this.projectList || !this.lastWidth) {
			return;
		}

		this.projectList.layout(this.projects.length * PROJECT_ROW_HEIGHT, this.lastWidth);
	}

	private renderList(): void {
		if (!this.list || !this.projectsHost || !this.projectList) {
			return;
		}

		const store = new DisposableStore();

		this.renderStore.value = store;
		clearNode(this.list);

		const active = this.workspaces.selectedOrganizationId ?? this.workspaces.organizations[0]?.organization.id;
		let current: IWorkspaceOrganization | undefined;

		for (const entry of this.workspaces.organizations) {
			const isActive = entry.organization.id === active;
			const apps = entry.projects.flatMap(project => project.apps);
			const cloned = apps.filter(app => this.workspaces.isCloned(app)).length;
			const button = append(this.list, $('button.ap-ws-org', { type: 'button' }));

			current = isActive ? entry : current;
			button.classList.toggle('active', isActive);
			button.setAttribute('aria-current', String(isActive));
			append(button, $('span.ap-ws-initials')).textContent = initials(entry.organization.name);

			const text = append(button, $('span.ap-ws-org-text'));

			append(text, $('span.ap-ws-org-name')).textContent = entry.organization.name;
			append(text, $('span.ap-ws-org-summary')).textContent = entry.error ?? localize('actionPlatform.organizations.cloned', "{0} of {1} cloned", cloned, apps.length);

			if (cloned > 0) {
				append(button, $('span.ap-ws-pill')).textContent = localize('actionPlatform.organizations.workspace', "Workspace");
			}

			store.add(addDisposableListener(button, EventType.CLICK, () => {
				this.workspaces.selectOrganization(entry.organization.id);
				openWorkspacesEditor(this.editorService);
			}));
		}

		this.renderProjects(current, store);
	}

	private renderProjects(current: IWorkspaceOrganization | undefined, store: DisposableStore): void {
		const host = this.projectsHost;
		const list = this.projectList;

		if (!host || !list) {
			return;
		}

		this.projects = (current?.projects ?? []).map(project => ({ id: project.project.id, name: project.project.name, apps: project.apps.length }));
		this.sectionHead?.remove();
		host.classList.toggle('empty', !this.projects.length);

		const head = $<HTMLButtonElement>('button.ap-ws-section-head', { type: 'button' });

		this.sectionHead = head;
		host.insertBefore(head, host.firstChild);
		head.setAttribute('aria-expanded', String(this.projectsExpanded));
		append(head, $(`span.codicon.codicon-chevron-${this.projectsExpanded ? 'down' : 'right'}`));
		append(head, $('span.ap-ws-section-title')).textContent = localize('actionPlatform.organizations.projects', "Projects");
		store.add(addDisposableListener(head, EventType.CLICK, () => {
			this.projectsExpanded = !this.projectsExpanded;
			this.renderList();
		}));

		if (this.projectListElement) {
			this.projectListElement.style.display = this.projectsExpanded && this.projects.length ? '' : 'none';
		}

		this.updatingSelection = true;

		try {
			list.splice(0, list.length, this.projects);

			const index = this.projects.findIndex(project => project.id === this.workspaces.focusedProjectId);

			list.setSelection(index >= 0 ? [index] : []);
		} finally {
			this.updatingSelection = false;
		}

		this.layoutProjects();
	}
}

class ActionPlatformOrganizationsViewContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformOrganizationsView';

	constructor() {
		super();

		const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
			id: ORGANIZATIONS_CONTAINER_ID,
			title: localize2('actionPlatform.organizationsContainer', "Organizations"),
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [ORGANIZATIONS_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
			icon: organizationsIcon,
			order: -1
		}, ViewContainerLocation.Sidebar);
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

		viewsRegistry.registerViews([{
			id: ORGANIZATIONS_VIEW_ID,
			name: localize2('actionPlatform.organizationsView', "Organizations"),
			ctorDescriptor: new SyncDescriptor(OrganizationsPane),
			containerIcon: organizationsIcon,
			canToggleVisibility: false,
			canMoveView: true,
			order: 0
		}], container);
		viewsRegistry.registerViewWelcomeContent(ORGANIZATIONS_VIEW_ID, {
			content: localize('actionPlatform.organizationsSignIn', "Sign in to see your organizations.\n[Sign In]({0})", createCommandUri(ActionPlatformCommands.ShowWelcome).toString()),
			when: ContextKeyExpr.not('actionPlatform.signedIn')
		});
	}
}

registerWorkbenchContribution2(ActionPlatformOrganizationsViewContribution.ID, ActionPlatformOrganizationsViewContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SELECT_ORGANIZATION_COMMAND,
			title: localize2('actionPlatform.organizations.show', "Show Organization"),
			f1: false
		});
	}

	async run(accessor: ServicesAccessor, organizationId?: string): Promise<void> {
		if (typeof organizationId === 'string') {
			accessor.get(IActionPlatformWorkspaces).selectOrganization(organizationId);
		}

		await openWorkspacesEditor(accessor.get(IEditorService));
	}
});
