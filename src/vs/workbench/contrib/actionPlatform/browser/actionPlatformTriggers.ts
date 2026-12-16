/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ActionPlatformTaskSettings } from '../common/actionPlatformDefaults.js';
import { buildPipeline } from '../common/actionPlatformNewTaskPipeline.js';
import { draftLane } from '../common/actionPlatformTasks.js';
import { MAX_TASKS_PER_POLL, SCHEDULED_AUDIT_DESCRIPTION, scheduledAuditTitle, scheduleDue, triggerAutonomy, triggerIssues, triggerPreset } from '../common/actionPlatformTriggers.js';
import { IActionPlatformAppIssues } from './actionPlatformAppIssues.js';
import { IActionPlatformAgentDetection } from './actionPlatformQuickSetup.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

const LAST_AUDIT_KEY = 'actionPlatform.triggers.lastAudit';
const CHECK_INTERVAL_MS = 60_000;

class ActionPlatformTriggers extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformTriggers';

	private running = false;
	private lastPoll = 0;

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformAppIssues private readonly appIssues: IActionPlatformAppIssues,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IActionPlatformTaskEngine private readonly engine: IActionPlatformTaskEngine,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IStorageService private readonly storage: IStorageService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(new IntervalTimer()).cancelAndSet(() => this.check(), CHECK_INTERVAL_MS);
	}

	private async check(): Promise<void> {
		const minutes = Math.max(1, Number(this.configuration.getValue(ActionPlatformTaskSettings.TriggerPollMinutes)) || 10);

		if (this.running || Date.now() - this.lastPoll < minutes * 60_000) {
			return;
		}

		const label = String(this.configuration.getValue(ActionPlatformTaskSettings.TriggerIssueLabel) ?? '').trim();
		const auditHours = Number(this.configuration.getValue(ActionPlatformTaskSettings.TriggerAuditHours)) || 0;

		if (!label && !auditHours) {
			return;
		}

		this.running = true;
		this.lastPoll = Date.now();

		try {
			if (!await this.platform.session()) {
				return;
			}

			await this.tasks.ready;

			const created = [...label ? await this.pollIssues(label) : [], ...auditHours ? await this.scheduleAudits(auditHours) : []];

			if (created.length) {
				await this.engine.send(created);
			}
		} catch (err) {
			this.logService.warn(`[actionPlatform] trigger poll failed: ${err}`);
		} finally {
			this.running = false;
		}
	}

	private activeApps(): { readonly project: string; readonly apps: readonly IWorkspaceApp[] }[] {
		const organizations = this.workspaces.organizations;
		const organization = organizations.find(candidate => candidate.organization.id === this.workspaces.selectedOrganizationId) ?? organizations[0];

		return (organization?.projects ?? []).map(project => ({ project: project.project.name, apps: project.apps.filter(app => this.workspaces.isCloned(app)) })).filter(entry => entry.apps.length);
	}

	private async pollIssues(label: string): Promise<string[]> {
		const preset = triggerPreset(this.configuration.getValue(ActionPlatformTaskSettings.TriggerIssuePreset));
		const autonomy = triggerAutonomy(this.configuration.getValue(ActionPlatformTaskSettings.TriggerAutonomy));
		const defaults = this.detection.defaults();
		const created: string[] = [];

		for (const { apps } of this.activeApps()) {
			for (const app of apps) {
				const result = await this.appIssues.list(app, CancellationToken.None);

				for (const issue of triggerIssues(result.issues, label, this.tasks.tasks)) {
					if (created.length >= MAX_TASKS_PER_POLL) {
						return created;
					}

					const task = await this.tasks.create({
						title: issue.title,
						description: issue.body.trim() || issue.title,
						organizationId: app.organization.id,
						projectId: app.project.id,
						apps: [draftLane({ appId: app.app.id, appName: app.app.name, appKey: app.key }, defaults.provider ?? 'claude', defaults.models[defaults.provider ?? 'claude'])],
						createdBy: 'trigger',
						defaults,
						createIssue: false,
						issue: { number: issue.number, url: issue.url },
						pipeline: buildPipeline(preset),
						autonomy,
					});

					created.push(task.id);
				}
			}
		}

		return created;
	}

	private async scheduleAudits(hours: number): Promise<string[]> {
		const last = this.storage.getNumber(LAST_AUDIT_KEY, StorageScope.APPLICATION);
		const now = Date.now();

		if (!scheduleDue(last, now, hours)) {
			return [];
		}

		const defaults = this.detection.defaults();
		const created: string[] = [];

		for (const { project, apps } of this.activeApps()) {
			const task = await this.tasks.create({
				title: scheduledAuditTitle(now, project),
				description: SCHEDULED_AUDIT_DESCRIPTION,
				organizationId: apps[0].organization.id,
				projectId: apps[0].project.id,
				apps: apps.map(app => draftLane({ appId: app.app.id, appName: app.app.name, appKey: app.key }, defaults.provider ?? 'claude', defaults.models[defaults.provider ?? 'claude'])),
				createdBy: 'trigger',
				defaults,
				pipeline: buildPipeline('audit'),
				autonomy: 'safe',
			});

			created.push(task.id);
		}

		this.storage.store(LAST_AUDIT_KEY, now, StorageScope.APPLICATION, StorageTarget.MACHINE);

		return created;
	}
}

registerWorkbenchContribution2(ActionPlatformTriggers.ID, ActionPlatformTriggers, WorkbenchPhase.Eventually);
