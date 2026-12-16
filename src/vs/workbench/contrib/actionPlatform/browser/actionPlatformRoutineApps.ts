/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { groupAppChoices, IAppChoice } from '../common/actionPlatformRoutines.js';
import { button } from './actionPlatformMissionControlParts.js';

export interface IAppsSelection {
	appKeys: string[];
}

/**
 * The shortest identifiable form of an app key that no longer resolves to a workspace app.
 */
export function missingAppId(key: string): string {
	const last = key.split('/').pop() ?? key;

	return last.length > 12 ? `${last.slice(0, 8)}...` : last;
}

/**
 * Multiselect of apps grouped by project: one search field, a list that stays open while selecting and removable chips.
 */
export function renderAppsPicker(parent: HTMLElement, store: DisposableStore, choices: readonly IAppChoice[], selection: IAppsSelection, onChange: () => void): { readonly section: HTMLElement; readonly searchBox: HTMLElement | undefined } {
	const section = append(parent, $('.ap-rt-block'));
	const head = append(section, $('.ap-rt-block-head'));

	append(head, $('h2')).textContent = localize('actionPlatform.routine.appsLabel', "Apps");

	const count = append(head, $('span.ap-rt-count'));

	if (!choices.length) {
		append(section, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.noWorkspaceApps', "No apps yet. Sign in and sync a workspace first.");

		return { section, searchBox: undefined };
	}

	const picker = append(section, $('.ap-rt-picker'));
	const searchBox = append(picker, $('.ap-rt-input-icon'));

	append(searchBox, $(`span${ThemeIcon.asCSSSelector(Codicon.search)}`)).setAttribute('aria-hidden', 'true');

	const search = append(searchBox, $('input')) as HTMLInputElement;
	const popover = append(picker, $('.ap-rt-popover'));
	const selected = append(section, $('.ap-rt-selected'));
	const chipStore = store.add(new DisposableStore());
	const optionStore = store.add(new DisposableStore());
	const byKey = new Map(choices.map(choice => [choice.key, choice]));
	let query = '';
	let open = false;
	let active = 0;
	let options: IAppChoice[] = [];

	search.dataset.focus = 'apps';
	search.placeholder = localize('actionPlatform.routine.appsSearch', "Search apps by name or project...");
	search.setAttribute('role', 'combobox');
	search.setAttribute('aria-controls', 'ap-rt-apps-list');
	search.setAttribute('aria-label', search.placeholder);
	search.setAttribute('aria-autocomplete', 'list');
	popover.id = 'ap-rt-apps-list';
	popover.setAttribute('role', 'listbox');
	popover.setAttribute('aria-multiselectable', 'true');

	const commit = (keys: string[]) => {
		selection.appKeys = keys;
		onChange();
		renderAll();
	};
	const toggle = (key: string) => commit(selection.appKeys.includes(key) ? selection.appKeys.filter(existing => existing !== key) : [...selection.appKeys, key]);
	const toggleGroup = (keys: readonly string[]) => {
		const all = keys.every(key => selection.appKeys.includes(key));

		commit(all ? selection.appKeys.filter(key => !keys.includes(key)) : [...selection.appKeys, ...keys.filter(key => !selection.appKeys.includes(key))]);
	};
	const renderSelected = () => {
		clearNode(selected);
		chipStore.clear();
		count.textContent = localize('actionPlatform.routine.appsSelected', "{0} selected", selection.appKeys.length);

		for (const key of selection.appKeys) {
			const choice = byKey.get(key);
			const name = choice?.app ?? localize('actionPlatform.routine.appUnavailable', "Unavailable app {0}", missingAppId(key));
			const chip = append(selected, $(`.ap-rt-app-chip${choice ? '' : '.missing'}`));

			append(chip, $(`span${ThemeIcon.asCSSSelector(choice ? Codicon.repo : Codicon.warning)}`)).setAttribute('aria-hidden', 'true');

			if (choice) {
				append(chip, $('span.ap-rt-chip-project')).textContent = choice.project;
			}

			append(chip, $('span.ap-rt-chip-name')).textContent = name;

			const remove = button(chip, `.ap-rt-icon-btn.${ThemeIcon.asClassName(Codicon.close).split(' ').join('.')}`, '', chipStore, () => toggle(key));

			remove.title = localize('actionPlatform.routine.removeApp', "Remove");
			remove.setAttribute('aria-label', localize('actionPlatform.routine.removeAppNamed', "Remove {0}", name));
		}
	};
	const renderOptions = () => {
		let activeRow: HTMLElement | undefined;

		clearNode(popover);
		optionStore.clear();
		popover.classList.toggle('open', open);
		search.setAttribute('aria-expanded', String(open));
		options = [];

		if (!open) {
			return;
		}

		const groups = groupAppChoices(choices, query);

		if (!groups.length) {
			append(popover, $('.ap-rt-hint.pad')).textContent = localize('actionPlatform.routine.appsNone', "No apps match.");
		}

		for (const group of groups) {
			const keys = group.apps.map(choice => choice.key);
			const allSelected = keys.every(key => selection.appKeys.includes(key));
			const groupRow = append(popover, $('.ap-rt-group'));

			append(groupRow, $('span.ap-rt-group-name')).textContent = group.project;
			append(groupRow, $('span.ap-rt-group-action')).textContent = allSelected ? localize('actionPlatform.routine.groupClear', "Clear group") : localize('actionPlatform.routine.groupSelect', "Select group");
			optionStore.add(addDisposableListener(groupRow, EventType.MOUSE_DOWN, e => {
				e.preventDefault();
				toggleGroup(keys);
			}));

			for (const choice of group.apps) {
				const index = options.push(choice) - 1;
				const checked = selection.appKeys.includes(choice.key);
				const row = append(popover, $(`.ap-rt-option${index === active ? '.active' : ''}${checked ? '.checked' : ''}`));

				if (index === active) {
					activeRow = row;
				}

				row.setAttribute('role', 'option');
				row.setAttribute('aria-selected', String(checked));
				append(row, $(`span${ThemeIcon.asCSSSelector(checked ? Codicon.check : Codicon.blank)}`)).setAttribute('aria-hidden', 'true');
				append(row, $('span.ap-rt-option-name')).textContent = choice.app;
				optionStore.add(addDisposableListener(row, EventType.MOUSE_DOWN, e => {
					e.preventDefault();
					active = index;
					toggle(choice.key);
				}));
			}
		}

		activeRow?.scrollIntoView({ block: 'nearest' });
	};
	const renderAll = () => {
		renderSelected();
		renderOptions();
	};

	store.add(addDisposableListener(search, EventType.FOCUS, () => {
		open = true;
		renderOptions();
	}));
	store.add(addDisposableListener(search, EventType.CLICK, () => {
		open = true;
		renderOptions();
	}));
	store.add(addDisposableListener(search, EventType.INPUT, () => {
		query = search.value;
		active = 0;
		open = true;
		renderOptions();
	}));
	store.add(addDisposableListener(search, EventType.KEY_DOWN, e => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			open = true;
			active = options.length ? (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length : 0;
			renderOptions();
		} else if ((e.key === 'Enter' || (e.key === ' ' && !query)) && open && options[active]) {
			e.preventDefault();
			toggle(options[active].key);
		} else if (e.key === 'Escape' && open) {
			e.preventDefault();
			e.stopPropagation();
			open = false;
			renderOptions();
		} else if (e.key === 'Backspace' && !search.value && selection.appKeys.length) {
			e.preventDefault();
			toggle(selection.appKeys[selection.appKeys.length - 1]);
		}
	}));
	store.add(addDisposableListener(search, EventType.BLUR, () => {
		open = false;
		renderOptions();
	}));
	renderAll();

	return { section, searchBox };
}
