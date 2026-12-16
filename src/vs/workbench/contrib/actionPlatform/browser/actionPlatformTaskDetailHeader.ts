/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { taskRounds } from '../common/actionPlatformMissionControl.js';
import { taskFacts, taskResultSummary } from '../common/actionPlatformTaskDetailSummary.js';
import { ITask } from '../common/actionPlatformTasks.js';
import { button, formatElapsed, formatTokens } from './actionPlatformMissionControlParts.js';

/**
 * Compact secondary line: apps, issue, tokens, duration, model and round, only when recorded.
 */
export function renderTaskFacts(container: HTMLElement, task: ITask, store: DisposableStore, openerService: IOpenerService): void {
	const line = append(container, $('.ap-td-header-facts'));
	const facts = taskFacts(task);
	const rounds = taskRounds(task).length;
	const models = [...new Set(task.apps.map(lane => lane.model).filter(Boolean))];
	const separator = () => append(line, $('span.ap-td-sep')).textContent = '·';
	let first = true;
	const text = (value: string, title?: string) => {
		if (!first) {
			separator();
		}

		first = false;

		const span = append(line, $('span'));

		span.textContent = value;

		if (title) {
			span.title = title;
		}
	};

	if (task.apps.length) {
		text(task.apps.length === 1 ? task.apps[0].appName : localize('actionPlatform.td.apps', "{0} apps", task.apps.length), task.apps.map(lane => lane.appName).join(', '));
	}

	if (task.issue) {
		const issue = task.issue;

		if (!first) {
			separator();
		}

		first = false;

		const link = append(line, $('a.ap-td-link'));

		link.textContent = localize('actionPlatform.mc.issueCrumb', "Issue #{0}", issue.number);
		link.setAttribute('href', issue.url);
		link.title = localize('actionPlatform.mc.openIssue', "Open Issue");
		store.add(addDisposableListener(link, EventType.CLICK, e => {
			e.preventDefault();
			openerService.open(URI.parse(issue.url));
		}));
	} else if (task.createIssue === false) {
		text(localize('actionPlatform.mc.noIssue', "No issue"));
	}

	if (facts.tokens) {
		text(localize('actionPlatform.td.tokens', "{0} tokens", formatTokens(facts.tokens)), facts.tokens.toLocaleString());
	}

	if (facts.duration !== undefined) {
		text(formatElapsed(facts.duration));
	}

	if (models.length === 1) {
		text(models[0]!);
	}

	if (rounds > 1) {
		text(localize('actionPlatform.mc.roundOf', "Round {0} of {1}", rounds, rounds));
	}
}

/**
 * Single result line derived from lane data; one precedence, never two contradicting states.
 */
export function renderResultSummary(container: HTMLElement, task: ITask): void {
	const summary = taskResultSummary(task);
	let text: string | undefined;
	let icon = Codicon.info;

	switch (summary.kind) {
		case 'merged':
			icon = Codicon.gitMerge;
			text = summary.total === 1 ? localize('actionPlatform.td.mergedOne', "Pull request merged") : localize('actionPlatform.td.mergedAll', "All {0} pull requests merged", summary.total);
			break;
		case 'attention':
			icon = Codicon.error;
			text = summary.count === 1 ? localize('actionPlatform.td.attentionOne', "1 application requires attention") : localize('actionPlatform.td.attentionMany', "{0} applications require attention", summary.count);
			break;
		case 'waiting':
			icon = Codicon.bell;
			text = summary.count === 1 ? localize('actionPlatform.td.waitingOne', "1 application is waiting for you") : localize('actionPlatform.td.waitingMany', "{0} applications are waiting for you", summary.count);
			break;
		case 'review':
			icon = Codicon.gitPullRequest;
			text = localize('actionPlatform.td.review', "{0} of {1} pull requests ready for review", summary.count, summary.total);
			break;
		case 'done':
			icon = Codicon.passFilled;
			text = localize('actionPlatform.td.done', "All {0} applications completed", summary.total);
			break;
		default:
			return;
	}

	const row = append(container, $(`.ap-td-result.${summary.kind}`));

	row.setAttribute('role', 'status');
	row.appendChild(renderIcon(icon));
	append(row, $('span')).textContent = text;
}

export interface ITaskInstructionsState {
	open: boolean;
	expanded: boolean;
}

/**
 * Collapsible task instructions rendered as Markdown, summary first with Show More and a copy action.
 */
export function renderTaskInstructions(container: HTMLElement, task: ITask, state: ITaskInstructionsState, rerender: () => void, markdownRenderer: IMarkdownRendererService, clipboardService: IClipboardService, store: DisposableStore): void {
	const description = task.description.trim();

	if (!description) {
		return;
	}

	const section = append(container, $(`.ap-td-instructions${state.open ? '.open' : ''}`));
	const head = append(section, $('.ap-td-instructions-head'));
	const toggle = button(head, '.ap-td-instructions-toggle', '', store, () => {
		state.open = !state.open;
		rerender();
	});

	toggle.appendChild(renderIcon(Codicon.chevronRight));
	append(toggle, $('span')).textContent = localize('actionPlatform.td.instructions', "Task Instructions");
	toggle.setAttribute('aria-expanded', String(state.open));
	toggle.dataset.focusKey = 'instructions';

	const copy = button(head, '.ap-td-btn.icon.compact', '', store, async () => {
		await clipboardService.writeText(task.description);
		copy.classList.add('copied');
		copy.replaceChildren(renderIcon(Codicon.check));
	});

	copy.appendChild(renderIcon(Codicon.copy));
	copy.title = localize('actionPlatform.td.copyInstructions', "Copy Instructions");
	copy.setAttribute('aria-label', copy.title);
	copy.dataset.focusKey = 'copyInstructions';

	if (!state.open) {
		append(section, $('.ap-td-instructions-summary')).textContent = description.split('\n').find(line => line.trim())?.replace(/^[#>*\-\s]+/, '') ?? '';

		return;
	}

	const body = append(section, $(`.ap-td-desc${state.expanded ? '.expanded' : ''}`));
	const rendered = store.add(markdownRenderer.render(new MarkdownString(task.description)));

	rendered.element.classList.add('ap-td-markdown');
	body.appendChild(rendered.element);

	if (description.length > 160 || description.includes('\n')) {
		const more = button(section, '.ap-td-link-button', state.expanded ? localize('actionPlatform.mc.showLess', "Show Less") : localize('actionPlatform.mc.showMore', "Show More"), store, () => {
			state.expanded = !state.expanded;
			rerender();
		});

		more.dataset.focusKey = 'description';
		more.setAttribute('aria-expanded', String(state.expanded));
	}
}
