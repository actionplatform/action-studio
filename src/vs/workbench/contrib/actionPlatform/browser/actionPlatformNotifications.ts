/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import Severity from '../../../../base/common/severity.js';
import { localize } from '../../../../nls.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { laneNoticeKind, LaneNoticeKind } from '../common/actionPlatformDigest.js';
import { ITaskApp } from '../common/actionPlatformTasks.js';
import { IActionPlatformAgentDetection } from './actionPlatformQuickSetup.js';
import { IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';

class ActionPlatformNotifications extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformNotifications';

	private readonly last = new Map<string, LaneNoticeKind | undefined>();

	constructor(
		@IActionPlatformTaskEngine private readonly engine: IActionPlatformTaskEngine,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this._register(this.engine.onDidChangeLane(({ taskId, appId, lane }) => this.onLane(taskId, appId, lane)));
	}

	private onLane(taskId: string, appId: string, lane: ITaskApp): void {
		const key = `${taskId}/${appId}`;
		const kind = laneNoticeKind(lane);

		if (this.last.get(key) === kind) {
			return;
		}

		this.last.set(key, kind);

		const title = this.tasks.get(taskId)?.title ?? taskId;

		if (!kind || !this.detection.defaults().notify) {
			return;
		}

		const reason = lane.blockedReason?.split('\n')[0] ?? '';

		switch (kind) {
			case 'gate':
				this.notifications.prompt(Severity.Info, localize('actionPlatform.notice.gate', "{0}, {1}: {2}", taskId, lane.appName, reason || title), [{ label: localize('actionPlatform.notice.approve', "Approve"), run: () => this.engine.approveGate(taskId, appId) }], { sticky: true });
				break;
			case 'blocked':
			case 'failed':
				this.notifications.prompt(Severity.Warning, localize('actionPlatform.notice.stuck', "{0}, {1} needs you: {2}", taskId, lane.appName, reason || title), [{ label: localize('actionPlatform.notice.retry', "Retry"), run: () => this.engine.retry([taskId], appId) }]);
				break;
			default:
				this.notifications.info(localize('actionPlatform.notice.done', "{0}, {1} finished: {2}", taskId, lane.appName, title));
		}
	}
}

registerWorkbenchContribution2(ActionPlatformNotifications.ID, ActionPlatformNotifications, WorkbenchPhase.AfterRestored);
