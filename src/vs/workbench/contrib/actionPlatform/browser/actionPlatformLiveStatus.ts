/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { IActionPlatformLivePublisher, LiveStatus } from './actionPlatformLivePublisher.js';
import { IActionPlatformService } from './actionPlatformService.js';

const category = localize2('actionPlatform.category', "Action Platform");
const SHOW_COMMAND = 'actionPlatform.live.showStatus';
const TURN_ON_COMMAND = 'actionPlatform.live.turnOn';
const TURN_OFF_COMMAND = 'actionPlatform.live.turnOff';

function statusText(status: LiveStatus, queued: number): string {
	switch (status) {
		case 'on': return localize('actionPlatform.live.statusOn', "Live: On");
		case 'offline': return localize('actionPlatform.live.statusOffline', "Live: Offline, {0} Queued", queued);
		case 'needsWrite': return localize('actionPlatform.live.statusNeedsWrite', "Live: Needs Write Access");
		default: return localize('actionPlatform.live.statusOff', "Live: Off");
	}
}

class ActionPlatformLiveStatusContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformLiveStatus';

	private readonly entry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());

	constructor(
		@IActionPlatformLivePublisher private readonly publisher: IActionPlatformLivePublisher,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
	) {
		super();
		this._register(publisher.onDidChangeStatus(() => this.update()));
		this.update();
	}

	private update(): void {
		if (this.publisher.status === 'off') {
			this.entry.clear();

			return;
		}

		const text = statusText(this.publisher.status, this.publisher.queued);
		const icon = this.publisher.status === 'on' ? '$(broadcast)' : '$(warning)';
		const props: IStatusbarEntry = {
			name: localize('actionPlatform.live.statusName', "Action Platform Live"),
			text: `${icon} ${text}`,
			ariaLabel: text,
			tooltip: this.publisher.lastError ?? text,
			command: SHOW_COMMAND,
		};

		if (this.entry.value) {
			this.entry.value.update(props);
		} else {
			this.entry.value = this.statusbarService.addEntry(props, 'actionPlatform.live', StatusbarAlignment.RIGHT, 0);
		}
	}
}

registerWorkbenchContribution2(ActionPlatformLiveStatusContribution.ID, ActionPlatformLiveStatusContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: TURN_ON_COMMAND, title: localize2('actionPlatform.live.turnOn', "Turn On Live"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IActionPlatformLivePublisher).setEnabled(true);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: TURN_OFF_COMMAND, title: localize2('actionPlatform.live.turnOff', "Turn Off Live"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IActionPlatformLivePublisher).setEnabled(false);
	}
});

type LiveChoice = IQuickPickItem & { readonly id: 'toggle' | 'error' | 'open' | 'copy' };

registerAction2(class extends Action2 {
	constructor() {
		super({ id: SHOW_COMMAND, title: localize2('actionPlatform.live.showStatus', "Show Live Status"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const publisher = accessor.get(IActionPlatformLivePublisher);
		const quickInput = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const clipboard = accessor.get(IClipboardService);
		const opener = accessor.get(IOpenerService);
		const platform = accessor.get(IActionPlatformService);
		const choices: LiveChoice[] = [
			{ id: 'toggle', label: publisher.enabled ? localize('actionPlatform.live.choiceOff', "Turn Live Off") : localize('actionPlatform.live.choiceOn', "Turn Live On"), description: statusText(publisher.status, publisher.queued) },
			{ id: 'error', label: localize('actionPlatform.live.choiceError', "Show Last Error") },
			{ id: 'open', label: localize('actionPlatform.live.choiceOpen', "Open Live on the Web") },
			{ id: 'copy', label: localize('actionPlatform.live.choiceCopy', "Copy Machine Id") },
		];
		const picked = await quickInput.pick(choices, { placeHolder: localize('actionPlatform.live.statusPlaceholder', "Action Platform Live") });

		switch (picked?.id) {
			case 'toggle':
				await publisher.setEnabled(!publisher.enabled);
				break;
			case 'error':
				notifications.info(publisher.lastError ?? localize('actionPlatform.live.noError', "No errors."));
				break;
			case 'open': {
				const session = await platform.session();

				if (session) {
					await opener.open(URI.parse(`${session.server.replace(/\/+$/, '')}/live/tasks`));
				}

				break;
			}
			case 'copy':
				if (publisher.machineId) {
					await clipboard.writeText(publisher.machineId);
				}

				break;
		}
	}
});
