/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LiveFilter, matchesLiveFilter } from './actionPlatformMissionControl.js';

export interface ILogEvent {
	readonly at: number;
	readonly appId?: string;
	readonly kind: string;
	readonly text: string;
}

/**
 * Consecutive events with the same kind and text, shown as one row.
 */
export interface ILogGroup<T extends ILogEvent> {
	readonly key: string;
	readonly events: T[];
}

export interface ILogQuery {
	readonly appId: string;
	readonly clearedAt: number;
	readonly filter: LiveFilter;
	readonly query: string;
}

export interface ITextMatch {
	readonly start: number;
	readonly end: number;
}

export interface ILinkSegment {
	readonly text: string;
	readonly href?: string;
}

export type LogTextFormat = 'markdown' | 'diff' | 'error' | 'command' | 'plain';

const LONG_LINES = 12;

const LONG_CHARS = 1500;

const LINK = /\bhttps?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}]/g;

const DIFF_LINE = /^(diff --git |@@ -\d+(,\d+)? \+\d+(,\d+)? @@|--- |\+\+\+ )/m;

const STACK_LINE = /^\s+(at\s.+|File ".+", line \d+.*)$|^\s*Traceback \(most recent call last\):/;

/**
 * Identity of an event for grouping repeats.
 */
export function logGroupKey(event: ILogEvent): string {
	return `${event.kind}\n${event.text.trim()}`;
}

/**
 * Adds the event to the last group when it repeats it, otherwise starts a new group. Returns true when merged.
 */
export function appendLogEvent<T extends ILogEvent>(groups: ILogGroup<T>[], event: T): boolean {
	const key = logGroupKey(event);
	const last = groups[groups.length - 1];

	if (last && last.key === key) {
		last.events.push(event);

		return true;
	}

	groups.push({ key, events: [event] });

	return false;
}

/**
 * Collapses runs of identical consecutive events into groups.
 */
export function groupLogEvents<T extends ILogEvent>(events: readonly T[]): ILogGroup<T>[] {
	const groups: ILogGroup<T>[] = [];

	for (const event of events) {
		appendLogEvent(groups, event);
	}

	return groups;
}

/**
 * Whether the event belongs to the app, is newer than the last clear and passes the type filter and search.
 */
export function matchesLogQuery(event: ILogEvent, query: ILogQuery): boolean {
	const needle = query.query.trim().toLowerCase();

	return event.appId === query.appId
		&& event.at >= query.clearedAt
		&& matchesLiveFilter(query.filter, event.kind, event.text)
		&& (!needle || event.text.toLowerCase().includes(needle) || event.kind.toLowerCase().includes(needle));
}

/**
 * Case-insensitive, non-overlapping occurrences of the query in the text.
 */
export function findTextMatches(text: string, query: string): ITextMatch[] {
	const needle = query.trim().toLowerCase();
	const matches: ITextMatch[] = [];

	if (!needle) {
		return matches;
	}

	const haystack = text.toLowerCase();
	let index = haystack.indexOf(needle);

	while (index >= 0) {
		matches.push({ start: index, end: index + needle.length });
		index = haystack.indexOf(needle, index + needle.length);
	}

	return matches;
}

/**
 * Splits text into plain parts and http(s) links.
 */
export function splitLinks(text: string): ILinkSegment[] {
	const segments: ILinkSegment[] = [];
	let last = 0;

	for (const match of text.matchAll(LINK)) {
		const start = match.index ?? 0;

		if (start > last) {
			segments.push({ text: text.slice(last, start) });
		}

		segments.push({ text: match[0], href: match[0] });
		last = start + match[0].length;
	}

	if (last < text.length) {
		segments.push({ text: text.slice(last) });
	}

	return segments;
}

/**
 * Whether the text is long enough to start collapsed.
 */
export function isLongLogText(text: string): boolean {
	return text.length > LONG_CHARS || text.split('\n').length > LONG_LINES;
}

/**
 * How an event body is rendered.
 */
export function logTextFormat(kind: string, text: string): LogTextFormat {
	if (kind === 'message' || kind === 'result') {
		return 'markdown';
	}

	if (kind === 'command') {
		return 'command';
	}

	if (kind === 'error' || text.split('\n').some(line => STACK_LINE.test(line))) {
		return 'error';
	}

	if (DIFF_LINE.test(text)) {
		return 'diff';
	}

	return 'plain';
}

/**
 * Whether a line is part of a stack trace.
 */
export function isStackLine(line: string): boolean {
	return STACK_LINE.test(line);
}

/**
 * Markdown fenced code block whose fence is longer than any backtick run inside the code.
 */
export function fenceCode(code: string, language: string): string {
	const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map(run => run.length));
	const fence = '`'.repeat(Math.max(3, longest + 1));

	return `${fence}${language}\n${code}\n${fence}`;
}

/**
 * Fixed-width 24-hour time so the timestamp column stays aligned.
 */
export function formatLogTime(at: number): string {
	const date = new Date(at);
	const pad = (value: number) => String(value).padStart(2, '0');

	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
