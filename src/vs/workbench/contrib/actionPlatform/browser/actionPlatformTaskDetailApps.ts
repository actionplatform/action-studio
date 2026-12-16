/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IRetryInfo } from '../common/actionPlatformMissionControl.js';
import { ITaskApp } from '../common/actionPlatformTasks.js';
import { formatElapsed } from './actionPlatformMissionControlParts.js';

/**
 * Column headings of the applications table, aligned with the cells of each lane row.
 */
export function renderLaneTableHead(container: HTMLElement): void {
	const head = append(container, $('.ap-td-apps-head'));

	head.setAttribute('aria-hidden', 'true');
	append(head, $('span.ap-td-col.app')).textContent = localize('actionPlatform.td.col.app', "App");
	append(head, $('span.ap-td-col.model')).textContent = localize('actionPlatform.td.col.model', "Model");
	append(head, $('span.ap-td-col.duration')).textContent = localize('actionPlatform.td.col.duration', "Duration");
	append(head, $('span.ap-td-col.retries')).textContent = localize('actionPlatform.td.col.retries', "Retries");
	append(head, $('span.ap-td-col.pr')).textContent = localize('actionPlatform.td.col.pullRequest', "Pull Request");
	append(head, $('span.ap-td-col.status')).textContent = localize('actionPlatform.td.col.status', "Status");
	append(head, $('span.ap-td-col.actions')).textContent = localize('actionPlatform.td.col.actions', "Actions");
}

/**
 * Model, duration, retries and pull request cells of one lane row.
 */
export function renderLaneCells(row: HTMLElement, lane: ITaskApp, elapsed: number | undefined, retry: IRetryInfo | undefined, store: DisposableStore, openerService: IOpenerService): void {
	const model = append(row, $('span.ap-td-col.model'));

	model.textContent = `${lane.provider}${lane.model ? ` ${lane.model}` : ''}`;
	model.title = model.textContent;
	append(row, $('span.ap-td-col.duration')).textContent = elapsed !== undefined ? formatElapsed(elapsed) : '';

	const retries = append(row, $('span.ap-td-col.retries'));

	retries.textContent = retry ? localize('actionPlatform.td.retryOf', "{0}/{1}", retry.attempt, retry.max) : '';
	retries.title = retry ? localize('actionPlatform.mc.retryOf', "retry {0} of {1}", retry.attempt, retry.max) : '';

	const cell = append(row, $('span.ap-td-col.pr'));
	const pullRequest = lane.pullRequest;

	if (!pullRequest) {
		return;
	}

	const link = append(cell, $('a.ap-td-link'));

	link.textContent = localize('actionPlatform.td.prNumber', "#{0}", pullRequest.number);
	link.setAttribute('href', pullRequest.url);
	link.title = pullRequest.draft ? localize('actionPlatform.td.openDraftPr', "Open Draft Pull Request") : localize('actionPlatform.td.openPr', "Open Pull Request");
	store.add(addDisposableListener(link, EventType.CLICK, e => {
		e.preventDefault();
		e.stopPropagation();
		openerService.open(URI.parse(pullRequest.url));
	}));
}
