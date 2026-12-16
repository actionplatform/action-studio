/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IHubItem, RoutineSkill } from '../common/actionPlatformRoutines.js';
import { button } from './actionPlatformMissionControlParts.js';
import { IActionPlatformRoutines, IInstalledSkill, ISavedSkill } from './actionPlatformRoutinesService.js';

export type SkillTab = 'library' | 'hub' | 'installed' | 'name' | 'write';

const SKILL_NAME = /^[a-z0-9][a-z0-9:_-]*$/i;

export interface IWriteDraft {
	name: string;
	description: string;
	body: string;
	save: boolean;
}

/**
 * What the skills section remembers while the form re-renders: the open tab, searches and the skill being written.
 */
export class SkillsUiState {
	open = false;
	tab: SkillTab = 'library';
	readonly queries: Record<SkillTab, string> = { library: '', hub: '', installed: '', name: '', write: '' };
	write: IWriteDraft = { name: '', description: '', body: '', save: true };
	hubItems: IHubItem[] | undefined;
	hubBusy: string | undefined;
	hubError: string | undefined;
	installed: IInstalledSkill[] | undefined;
}

export interface ISkillsDraft {
	skills: RoutineSkill[];
}

function matches(query: string, ...texts: readonly string[]): boolean {
	const wanted = query.trim().toLowerCase();

	return !wanted || texts.some(text => text.toLowerCase().includes(wanted));
}

/**
 * The collapsible skills section of the routine form: tabs, search and rows with a checkbox, all inline.
 * Selecting a skill changes the draft at once; the routine stores it only on save.
 */
export function renderSkillsSection(parent: HTMLElement, store: DisposableStore, routines: IActionPlatformRoutines, draft: ISkillsDraft, state: SkillsUiState, onChange: () => void, run: (action: () => Promise<unknown>) => Promise<void>): { readonly section: HTMLElement; readonly error: HTMLElement } {
	const section = append(parent, $('.ap-rt-block.ap-rt-skills'));
	const toggle = append(section, $('button.ap-rt-skills-head')) as HTMLButtonElement;
	const chevron = append(toggle, $('span'));

	chevron.setAttribute('aria-hidden', 'true');
	append(toggle, $('h2')).textContent = localize('actionPlatform.routine.skillsLabel', "Skills");

	const count = append(toggle, $('span.ap-rt-count'));

	toggle.dataset.focus = 'skill';
	toggle.type = 'button';
	append(section, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.skillsHint', "Combine skills to give the agent the right capabilities.");

	const summary = append(section, $('.ap-rt-skill-summary'));
	const panel = append(section, $('.ap-rt-skill-panel'));
	const error = append(section, $('.ap-rt-field-error'));
	const summaryStore = store.add(new DisposableStore());
	const bodyStore = store.add(new DisposableStore());
	let alive = true;

	store.add(toDisposable(() => alive = false));
	error.setAttribute('role', 'alert');

	const tabs = append(panel, $('.ap-rt-tabs'));
	const searchRow = append(panel, $('.ap-rt-input-icon'));

	append(searchRow, $(`span${ThemeIcon.asCSSSelector(Codicon.search)}`)).setAttribute('aria-hidden', 'true');

	const search = append(searchRow, $('input')) as HTMLInputElement;
	const body = append(panel, $('.ap-rt-skill-body'));
	const has = (name: string) => draft.skills.some(skill => skill.name === name);
	const set = (skill: RoutineSkill, on: boolean) => {
		draft.skills = on ? [...draft.skills.filter(existing => existing.name !== skill.name), skill] : draft.skills.filter(existing => existing.name !== skill.name);
		renderSummary();
		onChange();
	};
	const paintTabs = () => {
		for (const tab of tabs.children) {
			const selected = (tab as HTMLElement).dataset.tab === state.tab;

			tab.classList.toggle('selected', selected);
			tab.setAttribute('aria-selected', String(selected));
			(tab as HTMLElement).tabIndex = selected ? 0 : -1;
		}
	};
	const renderSummary = () => {
		clearNode(summary);
		summaryStore.clear();
		count.textContent = localize('actionPlatform.routine.skillsSelected', "{0} selected", draft.skills.length);
		chevron.className = ThemeIcon.asClassName(state.open ? Codicon.chevronDown : Codicon.chevronRight);
		toggle.setAttribute('aria-expanded', String(state.open));
		toggle.setAttribute('aria-label', localize('actionPlatform.routine.skillsToggle', "Skills, {0} selected", draft.skills.length));
		summary.hidden = state.open || !draft.skills.length;
		panel.hidden = !state.open;

		for (const skill of draft.skills) {
			const chip = append(summary, $('.ap-rt-skill-chip'));

			append(chip, $('span.ap-rt-chip-name')).textContent = skill.name;

			if (skill.kind === 'inline') {
				append(chip, $('span.ap-rt-chip-kind')).textContent = localize('actionPlatform.routine.ownSkill', "own");
			}

			const remove = button(chip, `.ap-rt-icon-btn.${ThemeIcon.asClassName(Codicon.close).split(' ').join('.')}`, '', summaryStore, () => {
				set(skill, false);
				paint();
			});

			remove.title = localize('actionPlatform.routine.removeSkill', "Remove");
			remove.setAttribute('aria-label', localize('actionPlatform.routine.removeSkillNamed', "Remove {0}", skill.name));
		}
	};
	const skillRow = (name: string, description: string, skill: RoutineSkill, extra: readonly (readonly [ThemeIcon, string, () => unknown])[] = [], onToggle?: (checked: boolean, box: HTMLInputElement) => void, disabled = false) => {
		const row = append(body, $('.ap-rt-skill-item'));
		const label = append(row, $('label.ap-rt-skill-pick'));
		const box = append(label, $('input')) as HTMLInputElement;
		const text = append(label, $('span.ap-rt-skill-text'));

		box.type = 'checkbox';
		box.checked = has(skill.name);
		box.disabled = disabled;
		append(text, $('span.ap-rt-skill-name')).textContent = name;
		append(text, $('span.ap-rt-skill-desc')).textContent = description;
		text.title = description;
		bodyStore.add(addDisposableListener(box, EventType.CHANGE, () => onToggle ? onToggle(box.checked, box) : set(skill, box.checked)));

		for (const [icon, title, action] of extra) {
			const extraButton = button(row, `.ap-rt-icon-btn.${ThemeIcon.asClassName(icon).split(' ').join('.')}`, '', bodyStore, action);

			extraButton.title = title;
			extraButton.setAttribute('aria-label', localize('actionPlatform.routine.skillActionNamed', "{0}: {1}", title, name));
		}
	};
	const empty = (message: string, actions: readonly (readonly [string, () => void])[] = []) => {
		const box = append(body, $('.ap-rt-skill-empty'));

		append(box, $('.ap-rt-hint')).textContent = message;

		const row = append(box, $('.ap-rt-skill-empty-actions'));

		for (const [label, action] of actions) {
			button(row, '.ap-rt-btn.small', label, bodyStore, action);
		}
	};
	const goTo = (tab: SkillTab) => {
		state.tab = tab;
		paint();
	};
	const openWriter = (skill: Pick<ISavedSkill, 'name' | 'description' | 'body'>) => {
		state.write = { name: skill.name, description: skill.description, body: skill.body, save: true };
		goTo('write');
	};
	const paint = () => {
		clearNode(body);
		bodyStore.clear();
		paintTabs();

		const hasSearch = state.tab === 'library' || state.tab === 'installed' || state.tab === 'hub';

		searchRow.hidden = !hasSearch;
		search.value = state.queries[state.tab];
		search.placeholder = state.tab === 'hub' ? localize('actionPlatform.routine.hubSearch', "Search the hub") : localize('actionPlatform.routine.skillsSearch', "Search skills...");
		search.setAttribute('aria-label', search.placeholder);

		switch (state.tab) {
			case 'library': return paintLibrary();
			case 'hub': return paintHub();
			case 'installed': return paintInstalled();
			case 'name': return paintByName();
			default: return paintWrite();
		}
	};
	const paintLibrary = () => {
		const library = routines.library();
		const shown = library.filter(skill => matches(state.queries.library, skill.name, skill.description));

		if (!library.length) {
			return empty(localize('actionPlatform.routine.libraryEmpty', "No saved skills yet."), [
				[localize('actionPlatform.routine.tabWrite', "Write my own"), () => goTo('write')],
				[localize('actionPlatform.routine.browseHub', "Browse the Hub"), () => goTo('hub')],
			]);
		}

		if (!shown.length) {
			return empty(localize('actionPlatform.routine.skillsNoMatch', "No skills match."));
		}

		for (const skill of shown) {
			skillRow(skill.name, skill.description, { kind: 'inline', name: skill.name, description: skill.description, body: skill.body }, [
				[Codicon.edit, localize('actionPlatform.routine.editSkill', "Edit"), () => openWriter(skill)],
				[Codicon.trash, localize('actionPlatform.routine.deleteSkill', "Delete"), () => run(async () => {
					await routines.deleteSkill(skill.name);
					paint();
				})],
			]);
		}
	};
	const searchHub = async () => {
		state.hubBusy = localize('actionPlatform.routine.hubSearching', "Searching...");
		state.hubError = undefined;
		paint();

		try {
			state.hubItems = await routines.searchHub(state.queries.hub);
		} catch (err) {
			state.hubItems = [];
			state.hubError = toErrorMessage(err);
		}

		state.hubBusy = undefined;

		if (alive) {
			paint();
		}
	};
	const paintHub = () => {
		if (state.hubBusy) {
			append(body, $('.ap-rt-hint')).textContent = state.hubBusy;
		}

		if (state.hubError) {
			append(body, $('.ap-rt-error')).textContent = state.hubError;
		}

		if (!state.hubItems && !state.hubBusy) {
			searchHub();

			return;
		}

		const shown = (state.hubItems ?? []).filter(item => matches(state.queries.hub, item.slug, item.description));

		if (!shown.length && !state.hubBusy && !state.hubError) {
			return empty(localize('actionPlatform.routine.hubEmpty', "No hub skills found. Press Enter to search again."), [
				[localize('actionPlatform.routine.tabByName', "By name"), () => goTo('name')],
			]);
		}

		for (const item of shown) {
			skillRow(item.version ? localize('actionPlatform.routine.hubVersioned', "{0} v{1}", item.slug, item.version) : item.slug, item.description, { kind: 'named', name: item.slug }, [], (checked, box) => {
				if (!checked) {
					set({ kind: 'named', name: item.slug }, false);

					return;
				}

				box.checked = false;
				run(async () => {
					state.hubBusy = localize('actionPlatform.routine.hubInstalling', "Installing {0}...", item.slug);
					paint();

					try {
						await routines.installFromHub(item.slug);
						state.installed = undefined;
						set({ kind: 'named', name: item.slug }, true);
					} finally {
						state.hubBusy = undefined;

						if (alive) {
							paint();
						}
					}
				});
			}, !!state.hubBusy);
		}
	};
	const paintInstalled = () => {
		if (!state.installed) {
			append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.loading', "Loading...");
			routines.installedSkills().then(skills => {
				state.installed = skills;

				if (alive) {
					paint();
				}
			}, err => {
				state.installed = [];

				if (alive) {
					paint();
				}

				run(() => Promise.reject(err));
			});

			return;
		}

		const shown = state.installed.filter(skill => matches(state.queries.installed, skill.name, skill.description));

		if (!state.installed.length) {
			return empty(localize('actionPlatform.routine.installedEmpty', "No skills found in ~/.claude/skills."), [
				[localize('actionPlatform.routine.browseHub', "Browse the Hub"), () => goTo('hub')],
			]);
		}

		if (!shown.length) {
			return empty(localize('actionPlatform.routine.skillsNoMatch', "No skills match."));
		}

		for (const skill of shown) {
			skillRow(skill.name, skill.description, { kind: 'named', name: skill.name }, [
				[Codicon.copy, localize('actionPlatform.routine.editCopy', "Edit a Copy"), () => openWriter({ name: `${skill.name}-copy`, description: skill.description, body: skill.body })],
			]);
		}
	};
	const paintByName = () => {
		const row = append(body, $('.ap-rt-search'));
		const input = append(row, $('input.ap-rt-mono')) as HTMLInputElement;
		const add = () => {
			const value = input.value.trim();

			if (SKILL_NAME.test(value)) {
				state.queries.name = '';
				set({ kind: 'named', name: value }, true);
				paint();
			}
		};

		input.value = state.queries.name;
		input.placeholder = 'plugin:skill';
		input.setAttribute('aria-label', localize('actionPlatform.routine.skillNameLabel', "Skill name or plugin:skill"));
		bodyStore.add(addDisposableListener(input, EventType.INPUT, () => state.queries.name = input.value));
		bodyStore.add(addDisposableListener(input, EventType.KEY_DOWN, e => {
			if (e.key === 'Enter') {
				e.preventDefault();
				add();
			}
		}));
		button(row, '.ap-rt-btn', localize('actionPlatform.routine.add', "Add"), bodyStore, add);
		append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.byNameHint', "Not installed? The run continues with the prompt.");

		for (const skill of draft.skills.filter(candidate => candidate.kind === 'named')) {
			skillRow(skill.name, localize('actionPlatform.routine.namedSkill', "Added by name"), skill);
		}
	};
	const paintWrite = () => {
		const write = state.write;
		const fields = append(body, $('.ap-rt-row-fields'));
		const name = append(field(fields, localize('actionPlatform.routine.writeName', "Skill name")), $('input.ap-rt-mono')) as HTMLInputElement;
		const description = append(field(fields, localize('actionPlatform.routine.writeDescription', "When to use it (description)")), $('input')) as HTMLInputElement;
		const instructions = append(field(body, localize('actionPlatform.routine.writeBody', "Instructions (Markdown, the body of SKILL.md)")), $('textarea.ap-rt-mono')) as HTMLTextAreaElement;

		name.value = write.name;
		description.value = write.description;
		instructions.rows = 8;
		instructions.value = write.body;
		bodyStore.add(addDisposableListener(name, EventType.INPUT, () => write.name = name.value));
		bodyStore.add(addDisposableListener(description, EventType.INPUT, () => write.description = description.value));
		bodyStore.add(addDisposableListener(instructions, EventType.INPUT, () => write.body = instructions.value));

		const saveRow = append(body, $('label.ap-rt-check'));
		const save = append(saveRow, $('input')) as HTMLInputElement;

		save.type = 'checkbox';
		save.checked = write.save;
		bodyStore.add(addDisposableListener(save, EventType.CHANGE, () => write.save = save.checked));
		append(saveRow, $('span')).textContent = localize('actionPlatform.routine.saveLibrary', "Save to my skills library");

		const status = append(body, $('.ap-rt-field-error'));

		status.setAttribute('role', 'alert');
		button(body, '.ap-rt-btn', localize('actionPlatform.routine.addSkill', "Add Skill to Routine"), bodyStore, () => run(async () => {
			const skill = { name: write.name.trim(), description: write.description.trim(), body: write.body.trim() };

			if (!SKILL_NAME.test(skill.name) || !skill.body) {
				status.textContent = localize('actionPlatform.routine.writeInvalid', "Give the skill a name without spaces and write its instructions.");

				return;
			}

			if (write.save) {
				await routines.saveSkill(skill);
			}

			set({ kind: 'inline', ...skill }, true);
			state.write = { name: '', description: '', body: '', save: write.save };
			goTo('library');
		}));
		append(body, $('.ap-rt-hint')).textContent = localize('actionPlatform.routine.writeHint', "Each run gives the agent these instructions with the task, and it follows them first.");
	};
	const field = (parentElement: HTMLElement, label: string): HTMLElement => {
		const wrap = append(parentElement, $('label.ap-rt-field'));

		append(wrap, $('span.ap-rt-label')).textContent = label;

		return wrap;
	};
	const tabList: readonly (readonly [SkillTab, string])[] = [
		['library', localize('actionPlatform.routine.tabLibrary', "My library")],
		['hub', localize('actionPlatform.routine.tabHub', "Hub")],
		['installed', localize('actionPlatform.routine.tabInstalled', "Installed")],
		['name', localize('actionPlatform.routine.tabByName', "By name")],
		['write', localize('actionPlatform.routine.tabWrite', "Write my own")],
	];

	tabs.setAttribute('role', 'tablist');

	for (const [id, label] of tabList) {
		const tab = button(tabs, '.ap-rt-tab', label, store, () => goTo(id));

		tab.dataset.tab = id;
		tab.setAttribute('role', 'tab');
	}

	store.add(addDisposableListener(tabs, EventType.KEY_DOWN, e => {
		if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') {
			return;
		}

		const index = tabList.findIndex(([id]) => id === state.tab);
		const next = tabList[(index + (e.key === 'ArrowRight' ? 1 : -1) + tabList.length) % tabList.length][0];

		e.preventDefault();
		goTo(next);
		([...tabs.children].find(tab => (tab as HTMLElement).dataset.tab === next) as HTMLElement | undefined)?.focus();
	}));
	store.add(addDisposableListener(search, EventType.INPUT, () => {
		state.queries[state.tab] = search.value;
		paint();
	}));
	store.add(addDisposableListener(search, EventType.KEY_DOWN, e => {
		if (e.key === 'Enter' && state.tab === 'hub') {
			e.preventDefault();
			searchHub();
		}
	}));
	store.add(addDisposableListener(panel, EventType.KEY_DOWN, e => {
		if (e.key === 'Escape') {
			e.stopPropagation();
			state.open = false;
			renderSummary();
			toggle.focus();
		}
	}));
	store.add(addDisposableListener(toggle, EventType.CLICK, () => {
		state.open = !state.open;
		renderSummary();

		if (state.open) {
			paint();
		}
	}));

	renderSummary();

	if (state.open) {
		paint();
	}

	return { section, error };
}
