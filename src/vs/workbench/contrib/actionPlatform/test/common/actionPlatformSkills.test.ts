/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildSkillsIndex, parseSkillFrontmatter, withSkillsIndex } from '../../common/actionPlatformSkills.js';

suite('ActionPlatform skills', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('frontmatter yields name and description, and bad input yields nothing', () => {
		assert.deepStrictEqual([
			parseSkillFrontmatter('---\nname: orient\ndescription: "Find the app."\n---\nbody'),
			parseSkillFrontmatter('---\r\nname: deploy\r\ndescription: Ship it.\r\n---\r\n'),
			parseSkillFrontmatter('no frontmatter'),
			parseSkillFrontmatter('---\ndescription: nameless\n---'),
		], [
			{ name: 'orient', description: 'Find the app.' },
			{ name: 'deploy', description: 'Ship it.' },
			undefined,
			undefined,
		]);
	});

	test('index is sorted, shortened and capped by the budget', () => {
		const skills = [
			{ name: 'b-skill', description: 'x'.repeat(400), path: '/p/b/SKILL.md' },
			{ name: 'a-skill', description: 'Does a.', path: '/p/a/SKILL.md' },
		];
		const index = buildSkillsIndex(skills);
		const small = buildSkillsIndex(skills, 5);

		assert.deepStrictEqual({
			lines: index.split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(0, 20)),
			capped: index.includes('x'.repeat(200)),
			small,
			empty: buildSkillsIndex([]),
		}, {
			lines: ['- a-skill: Does a. (', '- b-skill: xxxxxxxxx'],
			capped: false,
			small: '',
			empty: '',
		});
	});

	test('index goes before the output contract', () => {
		const prompt = '# Task\n\nx\n\n# Output contract\n\ndone\n';

		assert.deepStrictEqual([
			withSkillsIndex(prompt, '# Platform skills'),
			withSkillsIndex('plain', '# Platform skills'),
			withSkillsIndex(prompt, ''),
		], [
			'# Task\n\nx\n\n# Platform skills\n\n# Output contract\n\ndone\n',
			'plain\n\n# Platform skills\n',
			prompt,
		]);
	});
});
