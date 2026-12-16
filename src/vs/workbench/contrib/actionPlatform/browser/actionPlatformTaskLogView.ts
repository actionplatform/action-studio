/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { parseAnsi } from '../common/actionPlatformAnsi.js';
import { isNearBottom, LIVE_FILTERS, LiveFilter, redactSecrets, splitContextUpdates } from '../common/actionPlatformMissionControl.js';
import { appendLogEvent, fenceCode, findTextMatches, formatLogTime, groupLogEvents, ILogGroup, ILogQuery, isLongLogText, isStackLine, logTextFormat, matchesLogQuery, splitLinks } from '../common/actionPlatformTaskLog.js';
import { ITaskEventRecord } from './actionPlatformTasksService.js';

const PAGE_ROWS = 500;

const MAX_GROUPS = 4000;

/**
 * Log view state kept by the owner so it survives re-renders.
 */
export interface ITaskLogState {
	filter: LiveFilter;
	query: string;
	autoScroll: boolean;
	following: boolean;
	paused: boolean;
	raw: boolean;
	scrollTop: number | undefined;
	limit: number;
	readonly clearedAt: Map<string, number>;
	readonly expanded: WeakSet<ITaskEventRecord>;
	readonly repeatsOpen: WeakSet<ITaskEventRecord>;
}

export function createTaskLogState(): ITaskLogState {
	return { filter: 'all', query: '', autoScroll: true, following: true, paused: false, raw: false, scrollTop: undefined, limit: PAGE_ROWS, clearedAt: new Map(), expanded: new WeakSet(), repeatsOpen: new WeakSet() };
}

/**
 * What the log view needs from its owner.
 */
export interface ITaskLogHost {
	readonly appId: string;
	readonly appName: string;
	events(): readonly ITaskEventRecord[];
	isDocked(): boolean;
	isMaximized(): boolean;
	toggleMaximized(): void;
	canStop(): boolean;
	stop(): void;
}

interface IRow {
	readonly group: ILogGroup<ITaskEventRecord>;
	readonly element: HTMLElement;
	readonly store: DisposableStore;
	readonly repeat: MutableDisposable<IDisposable>;
	readonly status: HTMLElement;
	repeats?: HTMLElement;
}

export function logIcon(kind: string): ThemeIcon {
	switch (kind) {
		case 'message': return Codicon.comment;
		case 'result': return Codicon.check;
		case 'command': return Codicon.terminal;
		case 'toolCall': return Codicon.tools;
		case 'toolResult': return Codicon.output;
		case 'fileEdit': return Codicon.edit;
		case 'error': return Codicon.error;
		case 'permission': return Codicon.shield;
		case 'input': return Codicon.account;
		case 'usage': return Codicon.dashboard;
		default: return Codicon.circleSmall;
	}
}

function liveFilterLabel(filter: LiveFilter): string {
	switch (filter) {
		case 'all': return localize('actionPlatform.mc.filter.all', "All");
		case 'messages': return localize('actionPlatform.mc.filter.messages', "Messages");
		case 'tools': return localize('actionPlatform.mc.filter.tools', "Tools");
		case 'commands': return localize('actionPlatform.mc.filter.commands', "Commands");
		case 'tests': return localize('actionPlatform.mc.filter.tests', "Tests");
		case 'errors': return localize('actionPlatform.mc.filter.errors', "Errors");
	}
}

/**
 * Live output of one task lane: toolbar, grouped and searchable entries, incremental appends and smart scrolling.
 */
export class TaskLogView extends Disposable {

	private readonly toolbar: HTMLElement;
	private readonly log: HTMLElement;
	private readonly jump: HTMLButtonElement;
	private readonly jumpLabel: HTMLElement;
	private readonly count: HTMLElement;
	private readonly earlier: HTMLButtonElement;
	private readonly rowsElement: HTMLElement;
	private readonly toggles = new Map<string, HTMLButtonElement>();
	private maximize!: HTMLButtonElement;
	private stopButton!: HTMLButtonElement;
	private groups: ILogGroup<ITaskEventRecord>[] = [];
	private rows: IRow[] = [];
	private hidden = 0;
	private unseen = 0;
	private matches = 0;
	private empty: HTMLElement | undefined;

	constructor(
		container: HTMLElement,
		private readonly state: ITaskLogState,
		private readonly host: ITaskLogHost,
		@IMarkdownRendererService private readonly markdownRenderer: IMarkdownRendererService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super();

		const root = append(container, $('.ap-td-logview'));

		this.toolbar = append(root, $('.ap-td-livebar'));

		const wrap = append(root, $('.ap-td-logwrap'));

		this.log = append(wrap, $('.ap-td-log'));
		this.earlier = append(this.log, $('button.ap-td-log-earlier')) as HTMLButtonElement;
		this.rowsElement = append(this.log, $('.ap-td-log-rows'));
		this.jump = append(wrap, $('button.ap-td-jump')) as HTMLButtonElement;
		this.count = $('span.ap-td-search-count');
		this.log.setAttribute('role', 'log');
		this.log.setAttribute('aria-live', 'polite');
		this.log.setAttribute('aria-label', localize('actionPlatform.mc.liveLabel', "Live output of {0}", host.appName));
		this.log.tabIndex = 0;
		this.jump.appendChild(renderIcon(Codicon.arrowDown));
		this.jumpLabel = append(this.jump, $('span'));
		this.jump.hidden = true;
		this.earlier.hidden = true;
		this._register(toDisposable(() => this.clearRows()));
		this._register(addDisposableListener(this.jump, EventType.CLICK, () => this.scrollToLatest()));
		this._register(addDisposableListener(this.earlier, EventType.CLICK, () => this.showEarlier()));
		this._register(addDisposableListener(this.log, EventType.SCROLL, () => this.onScroll()));
		this.renderToolbar();
		this.renderAll();

		if (state.following || state.scrollTop === undefined) {
			this.log.scrollTop = this.log.scrollHeight;
		} else {
			this.log.scrollTop = state.scrollTop;
		}
	}

	/**
	 * Updates the state-dependent toolbar controls without rebuilding them.
	 */
	refresh(): void {
		const docked = this.host.isDocked();
		const maximized = this.host.isMaximized();
		const label = maximized ? localize('actionPlatform.mc.restoreLogs', "Restore Layout") : localize('actionPlatform.mc.maximizeLogs', "Maximize Logs");

		this.maximize.classList.toggle('ap-td-hidden', docked);
		this.maximize.classList.toggle('active', maximized);
		this.maximize.setAttribute('aria-pressed', String(maximized));
		this.maximize.setAttribute('aria-label', label);
		this.maximize.title = label;
		clearNode(this.maximize);
		this.maximize.appendChild(renderIcon(maximized ? Codicon.screenNormal : Codicon.screenFull));
		this.stopButton.disabled = !this.host.canStop();

		for (const [key, element] of this.toggles) {
			const active = key === 'autoScroll' ? this.state.autoScroll : key === 'pause' ? this.state.paused : this.state.raw;

			element.classList.toggle('active', active);
			element.setAttribute('aria-pressed', String(active));
		}

		clearNode(this.toggles.get('pause')!);
		this.toggles.get('pause')!.appendChild(renderIcon(this.state.paused ? Codicon.debugContinue : Codicon.debugPause));
	}

	/**
	 * Appends newly arrived events without rebuilding the rendered rows.
	 */
	append(events: readonly ITaskEventRecord[]): void {
		if (this.state.paused) {
			return;
		}

		const query = this.query();
		const matching = events.filter(event => matchesLogQuery(event, query));

		if (!matching.length) {
			return;
		}

		this.empty?.remove();
		this.empty = undefined;

		for (const event of matching) {
			if (appendLogEvent(this.groups, event)) {
				const row = this.rows[this.rows.length - 1];

				if (row) {
					this.updateRepeat(row);
				}
			} else {
				this.rows.push(this.renderRow(this.groups[this.groups.length - 1], true));
			}
		}

		this.matches += matching.length;
		this.trim();
		this.updateCount();

		if (this.state.autoScroll && this.state.following) {
			this.log.scrollTop = this.log.scrollHeight;
		} else {
			this.unseen += matching.length;
			this.jump.hidden = false;
			this.jumpLabel.textContent = localize('actionPlatform.mc.newEvents', "{0} New Events", this.unseen);
		}
	}

	private query(): ILogQuery {
		return { appId: this.host.appId, clearedAt: this.state.clearedAt.get(this.host.appId) ?? 0, filter: this.state.filter, query: this.state.query };
	}

	private visibleEvents(): ITaskEventRecord[] {
		const query = this.query();

		return this.host.events().filter(event => matchesLogQuery(event, query));
	}

	private renderToolbar(): void {
		const store = this._register(new DisposableStore());
		const search = append(this.toolbar, $('.ap-td-search'));

		search.appendChild(renderIcon(Codicon.search));

		const input = append(search, $('input')) as HTMLInputElement;

		input.type = 'search';
		input.value = this.state.query;
		input.placeholder = localize('actionPlatform.mc.searchOutput', "Search output");
		input.setAttribute('aria-label', input.placeholder);
		search.appendChild(this.count);
		store.add(addDisposableListener(input, EventType.INPUT, () => {
			this.state.query = input.value;
			this.renderAll();
		}));

		const filter = append(this.toolbar, $('.ap-td-log-filter'));

		filter.appendChild(renderIcon(Codicon.filter));

		const select = append(filter, $('select')) as HTMLSelectElement;

		select.setAttribute('aria-label', localize('actionPlatform.mc.liveFilters', "Filter output"));

		for (const value of LIVE_FILTERS) {
			const option = append(select, $('option')) as HTMLOptionElement;

			option.value = value;
			option.textContent = liveFilterLabel(value);
			option.selected = value === this.state.filter;
		}

		store.add(addDisposableListener(select, EventType.CHANGE, () => {
			this.state.filter = select.value as LiveFilter;
			this.state.following = true;
			this.renderAll();
		}));

		const actions = append(this.toolbar, $('.ap-td-live-actions'));

		this.toggles.set('autoScroll', this.iconButton(actions, '.ap-td-toggle', Codicon.arrowDown, localize('actionPlatform.mc.autoScroll', "Auto-scroll"), store, () => {
			this.state.autoScroll = !this.state.autoScroll;
			this.state.following = this.state.autoScroll;
			this.refresh();

			if (this.state.autoScroll) {
				this.scrollToLatest();
			}
		}));
		this.toggles.set('pause', this.iconButton(actions, '.ap-td-toggle', Codicon.debugPause, localize('actionPlatform.mc.pauseOutput', "Pause Output"), store, () => {
			this.state.paused = !this.state.paused;
			this.refresh();

			if (!this.state.paused) {
				this.renderAll();
			}
		}));
		this.iconButton(actions, '.ap-td-toggle', Codicon.copy, localize('actionPlatform.mc.copyOutput', "Copy Output"), store, () => this.clipboardService.writeText(this.visibleEvents().map(event => `${formatLogTime(event.at)} ${event.kind} ${redactSecrets(event.text)}`).join('\n')));
		this.iconButton(actions, '.ap-td-toggle', Codicon.clearAll, localize('actionPlatform.mc.clearView', "Clear View"), store, () => {
			this.state.clearedAt.set(this.host.appId, Date.now());
			this.renderAll();
		});
		this.toggles.set('raw', this.iconButton(actions, '.ap-td-toggle', Codicon.code, localize('actionPlatform.mc.rawOutput', "Raw Output"), store, () => {
			this.state.raw = !this.state.raw;
			this.refresh();
			this.renderAll();
		}));
		this.maximize = this.iconButton(actions, '.ap-td-toggle', Codicon.screenFull, localize('actionPlatform.mc.maximizeLogs', "Maximize Logs"), store, () => {
			if (!this.host.isDocked()) {
				this.host.toggleMaximized();
				this.refresh();
			}
		});

		const more = this.iconButton(actions, '.ap-td-toggle', Codicon.ellipsis, localize('actionPlatform.log.more', "More Actions"), store, () => this.showMore(more));

		this.stopButton = this.iconButton(actions, '.ap-td-btn.compact.ap-td-live-stop', Codicon.debugStop, localize('actionPlatform.mc.stopLane', "Stop"), store, () => this.host.stop(), true);
		this.refresh();
	}

	private iconButton(container: HTMLElement, classes: string, icon: ThemeIcon, label: string, store: DisposableStore, run: () => unknown, showLabel = false): HTMLButtonElement {
		const element = append(container, $(`button${classes}`)) as HTMLButtonElement;

		element.appendChild(renderIcon(icon));

		if (showLabel) {
			append(element, $('span')).textContent = label;
		} else {
			element.setAttribute('aria-label', label);
		}

		element.title = label;
		store.add(addDisposableListener(element, EventType.CLICK, e => {
			e.stopPropagation();
			run();
		}));

		return element;
	}

	private showMore(anchor: HTMLElement): void {
		const setAll = (open: boolean) => {
			for (const group of this.groups) {
				const first = group.events[0];

				if (open) {
					this.state.expanded.add(first);
				} else {
					this.state.expanded.delete(first);
					this.state.repeatsOpen.delete(first);
				}
			}

			this.renderAll();
		};

		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => [
				toAction({ id: 'actionPlatform.log.expandAll', label: localize('actionPlatform.log.expandAll', "Expand All Details"), run: () => setAll(true) }),
				toAction({ id: 'actionPlatform.log.collapseAll', label: localize('actionPlatform.log.collapseAll', "Collapse All Details"), run: () => setAll(false) }),
				toAction({ id: 'actionPlatform.log.showEarlier', label: localize('actionPlatform.log.showEarlierAction', "Show Earlier Events"), enabled: this.hidden > 0, run: () => this.showEarlier() }),
				toAction({ id: 'actionPlatform.log.jump', label: localize('actionPlatform.mc.jumpLatest', "Jump to Latest"), run: () => this.scrollToLatest() }),
			],
		});
	}

	private renderAll(): void {
		const events = this.visibleEvents();

		this.clearRows();
		this.unseen = 0;
		this.matches = events.length;
		this.groups = groupLogEvents(events);

		const start = Math.max(0, this.groups.length - this.state.limit);

		this.hidden = start;

		if (!events.length) {
			this.empty = append(this.rowsElement, $('.ap-td-log-empty'));
			this.empty.textContent = localize('actionPlatform.mc.noOutputYet', "No output yet.");
		}

		for (const group of this.groups.slice(start)) {
			this.rows.push(this.renderRow(group, false));
		}

		this.updateEarlier();
		this.updateCount();

		if (this.state.following) {
			this.log.scrollTop = this.log.scrollHeight;
			this.jump.hidden = true;
		}
	}

	private clearRows(): void {
		for (const row of this.rows) {
			row.store.dispose();
		}

		this.rows = [];
		this.empty = undefined;
		clearNode(this.rowsElement);
	}

	private trim(): void {
		while (this.rows.length > this.state.limit) {
			const row = this.rows.shift()!;

			row.store.dispose();
			row.element.remove();
			this.hidden++;
		}

		if (this.groups.length > MAX_GROUPS) {
			const drop = this.groups.length - MAX_GROUPS;

			this.groups.splice(0, drop);
			this.hidden = Math.max(0, this.hidden - drop);
		}

		this.updateEarlier();
	}

	private showEarlier(): void {
		const fromBottom = this.log.scrollHeight - this.log.scrollTop;

		this.state.limit += PAGE_ROWS;
		this.state.following = false;
		this.renderAll();
		this.log.scrollTop = this.log.scrollHeight - fromBottom;
	}

	private updateEarlier(): void {
		this.earlier.hidden = this.hidden === 0;
		this.earlier.textContent = localize('actionPlatform.log.showEarlier', "Show {0} Earlier Entries", this.hidden);
	}

	private updateCount(): void {
		this.count.textContent = this.state.query.trim() ? localize('actionPlatform.log.matches', "{0} matches", this.matches) : '';
	}

	private scrollToLatest(): void {
		this.state.following = true;
		this.unseen = 0;
		this.jump.hidden = true;
		this.log.scrollTop = this.log.scrollHeight;
	}

	private onScroll(): void {
		this.state.following = isNearBottom(this.log.scrollTop, this.log.clientHeight, this.log.scrollHeight);
		this.state.scrollTop = this.log.scrollTop;

		if (this.state.following) {
			this.unseen = 0;
			this.jump.hidden = true;
		} else if (!this.unseen) {
			this.jump.hidden = false;
			this.jumpLabel.textContent = localize('actionPlatform.mc.jumpLatest', "Jump to Latest");
		}
	}

	private renderRow(group: ILogGroup<ITaskEventRecord>, fresh: boolean): IRow {
		const event = group.events[0];
		const store = new DisposableStore();
		const element = append(this.rowsElement, $(`.ap-td-log-line.ap-mc-log-line.${event.kind}${fresh ? '.fresh' : ''}`));
		const time = append(element, $('span.ap-td-log-time'));
		const icon = append(element, $('span.ap-td-log-icon'));
		const body = append(element, $('.ap-td-log-text'));

		const status = append(element, $('.ap-td-log-status'));

		time.textContent = formatLogTime(event.at);
		time.title = new Date(event.at).toLocaleString();
		icon.appendChild(renderIcon(logIcon(event.kind)));
		icon.title = event.kind;
		this.renderBody(body, event, store);

		const row: IRow = { group, element, status, store, repeat: store.add(new MutableDisposable<IDisposable>()) };

		this.updateRepeat(row);

		return row;
	}

	private renderBody(body: HTMLElement, event: ITaskEventRecord, store: DisposableStore): void {
		const text = redactSecrets(event.text);
		const content = append(body, $('.ap-td-log-content'));

		if (this.state.raw) {
			content.textContent = text;
			body.classList.add('ap-td-log-raw');
		} else {
			switch (logTextFormat(event.kind, text)) {
				case 'markdown':
					this.renderMarkdown(content, body, text, store);
					break;
				case 'diff':
					this.renderCode(content, text, 'diff', store);
					break;
				case 'error':
					this.renderError(content, text, store);
					break;
				case 'command':
					this.renderPlain(content, `$ ${text}`, store);
					break;
				default:
					this.renderPlain(content, text, store);
			}
		}

		if (isLongLogText(text)) {
			const expanded = this.state.expanded.has(event);
			const toggle = append(body, $('button.ap-td-log-more')) as HTMLButtonElement;
			const update = () => {
				const open = this.state.expanded.has(event);

				content.classList.toggle('ap-td-log-clamped', !open);
				toggle.textContent = open ? localize('actionPlatform.log.showLess', "Show Less") : localize('actionPlatform.log.showMore', "Show More");
				toggle.setAttribute('aria-expanded', String(open));
			};

			content.classList.toggle('ap-td-log-clamped', !expanded);
			store.add(addDisposableListener(toggle, EventType.CLICK, () => {
				if (this.state.expanded.has(event)) {
					this.state.expanded.delete(event);
				} else {
					this.state.expanded.add(event);
				}

				update();
			}));
			update();
		}

		this.highlight(content);
	}

	private renderMarkdown(content: HTMLElement, body: HTMLElement, text: string, store: DisposableStore): void {
		const split = splitContextUpdates(text);

		if (split.text) {
			const rendered = store.add(this.markdownRenderer.render(new MarkdownString(split.text)));

			rendered.element.classList.add('ap-td-markdown');
			content.appendChild(rendered.element);
		}

		if (split.updates.length) {
			const details = append(body, $('details.ap-td-log-updates'));

			append(details, $('summary')).textContent = localize('actionPlatform.mc.contextUpdatesCount', "Context updates ({0})", split.updates.length);
			append(details, $('pre')).textContent = split.updates.join('\n\n');
		}
	}

	private renderCode(content: HTMLElement, text: string, language: string, store: DisposableStore): void {
		const rendered = store.add(this.markdownRenderer.render(new MarkdownString(fenceCode(text, language))));

		rendered.element.classList.add('ap-td-markdown', 'ap-td-log-code');
		content.appendChild(rendered.element);
	}

	private renderError(content: HTMLElement, text: string, store: DisposableStore): void {
		content.classList.add('ap-td-log-error');

		for (const line of text.split('\n')) {
			const element = append(content, $(isStackLine(line) ? 'div.ap-td-log-stack' : 'div'));

			this.appendLinks(element, line, [], store);
		}
	}

	private renderPlain(content: HTMLElement, text: string, store: DisposableStore): void {
		for (const segment of parseAnsi(text)) {
			this.appendLinks(content, segment.text, segment.classes, store);
		}
	}

	private appendLinks(container: HTMLElement, text: string, classes: readonly string[], store: DisposableStore): void {
		for (const part of splitLinks(text)) {
			const href = part.href;
			const element = append(container, $(href ? 'a.ap-td-log-link' : 'span'));

			element.textContent = part.text;

			if (classes.length) {
				element.classList.add(...classes);
			}

			if (href) {
				element.setAttribute('href', href);
				store.add(addDisposableListener(element, EventType.CLICK, e => {
					e.preventDefault();
					this.openerService.open(URI.parse(href));
				}));
			}
		}
	}

	private highlight(container: HTMLElement): void {
		const query = this.state.query;

		if (!query.trim()) {
			return;
		}

		const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
		const nodes: Text[] = [];

		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			nodes.push(node as Text);
		}

		for (const node of nodes) {
			const value = node.nodeValue ?? '';
			const matches = findTextMatches(value, query);

			if (!matches.length) {
				continue;
			}

			const fragment = container.ownerDocument.createDocumentFragment();
			let last = 0;

			for (const match of matches) {
				fragment.append(value.slice(last, match.start));

				const mark = $('mark.ap-td-log-match');

				mark.textContent = value.slice(match.start, match.end);
				fragment.append(mark);
				last = match.end;
			}

			fragment.append(value.slice(last));
			node.replaceWith(fragment);
		}
	}

	private updateRepeat(row: IRow): void {
		const events = row.group.events;
		const first = events[0];

		clearNode(row.status);
		row.repeat.clear();
		row.repeats?.remove();
		row.repeats = undefined;

		if (events.length < 2) {
			return;
		}

		const open = this.state.repeatsOpen.has(first);
		const badge = append(row.status, $('button.ap-td-log-count')) as HTMLButtonElement;
		const label = localize('actionPlatform.log.repeated', "Repeated {0} times", events.length);

		badge.textContent = `×${events.length}`;
		badge.title = label;
		badge.setAttribute('aria-label', label);
		badge.setAttribute('aria-expanded', String(open));
		row.element.classList.add('grouped');
		row.repeat.value = addDisposableListener(badge, EventType.CLICK, () => {
			if (this.state.repeatsOpen.has(first)) {
				this.state.repeatsOpen.delete(first);
			} else {
				this.state.repeatsOpen.add(first);
			}

			this.updateRepeat(row);
		});

		if (open) {
			const list = row.repeats = append(row.element, $('.ap-td-log-repeats'));

			for (const event of events) {
				append(list, $('span.ap-td-log-time')).textContent = formatLogTime(event.at);
			}
		}
	}
}
