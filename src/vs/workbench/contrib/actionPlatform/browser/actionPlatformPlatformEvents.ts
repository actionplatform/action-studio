/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ActionPlatformSettings } from '../common/actionPlatform.js';
import { ActionPlatformEventStreamClient, changesPipelines, IActionPlatformPlatformEvent } from '../common/actionPlatformEventStream.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformPipelinesService } from './actionPlatformPipelines.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';

const REFRESH_DELAY = 1_000;

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'actionPlatformEvents',
	title: localize('actionPlatform.configurationTitle', "Action Platform"),
	type: 'object',
	properties: {
		[ActionPlatformSettings.EventsStream]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('actionPlatform.eventsStream', "Refresh pipelines, pull requests and the App page as soon as the platform reports a change, over its event stream. Polling keeps running, and is all that is used when the server has no stream.")
		}
	}
});

export const IActionPlatformPlatformEvents = createDecorator<IActionPlatformPlatformEvents>('actionPlatformPlatformEvents');

export interface IActionPlatformPlatformEvents {
	readonly _serviceBrand: undefined;
	readonly onDidReceive: Event<IActionPlatformPlatformEvent>;
}

export class ActionPlatformPlatformEvents extends Disposable implements IActionPlatformPlatformEvents {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidReceive = this._register(new Emitter<IActionPlatformPlatformEvent>());
	readonly onDidReceive = this._onDidReceive.event;

	constructor(
		@IActionPlatformService platform: IActionPlatformService,
		@IActionPlatformBackend backend: IActionPlatformBackend,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		const client = this._register(new ActionPlatformEventStreamClient(lastEventId => platform.eventStream(lastEventId)));
		const restart = () => {
			if (backend.mode === 'remote' && configurationService.getValue<boolean>(ActionPlatformSettings.EventsStream) === true) {
				client.start();
			} else {
				client.stop();
			}
		};

		this._register(client.onDidReceive(event => this._onDidReceive.fire(event)));
		this._register(platform.onDidChangeSessions(restart));
		this._register(backend.onDidChange(restart));
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ActionPlatformSettings.EventsStream) || e.affectsConfiguration(ActionPlatformSettings.ServerUrl)) {
				restart();
			}
		}));
		restart();
	}
}

registerSingleton(IActionPlatformPlatformEvents, ActionPlatformPlatformEvents, InstantiationType.Eager);

class ActionPlatformPlatformEventsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformPlatformEvents';

	private readonly changed = new Set<string>();

	constructor(
		@IActionPlatformPlatformEvents events: IActionPlatformPlatformEvents,
		@IActionPlatformPipelinesService pipelines: IActionPlatformPipelinesService,
		@IActionPlatformWorkspaces workspaces: IActionPlatformWorkspaces,
	) {
		super();
		const refresh = this._register(new RunOnceScheduler(() => {
			const apps = workspaces.apps().filter(app => this.changed.has(app.app.id));
			this.changed.clear();

			if (apps.length) {
				pipelines.refresh(apps);
			}
		}, REFRESH_DELAY));

		this._register(events.onDidReceive(event => {
			if (event.app_id && changesPipelines(event)) {
				this.changed.add(event.app_id);

				if (!refresh.isScheduled()) {
					refresh.schedule();
				}
			}
		}));
	}
}

registerWorkbenchContribution2(ActionPlatformPlatformEventsContribution.ID, ActionPlatformPlatformEventsContribution, WorkbenchPhase.AfterRestored);
