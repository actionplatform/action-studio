/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { parseEmailRecipients, planHint, routineReach } from '../../common/actionPlatformPlanHint.js';
import { IRoutinePowers } from '../../common/actionPlatformRoutines.js';

const NONE: IRoutinePowers = { issues: false, fix: false, pullRequest: false, ship: false };

suite('ActionPlatform plan hint', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('no permission reaches only read', () => {
		assert.deepStrictEqual(routineReach(NONE, 'full'), ['read']);
	});

	test('permissions widen the reach', () => {
		assert.deepStrictEqual({
			fix: routineReach({ ...NONE, fix: true }, 'safe'),
			issues: routineReach({ ...NONE, issues: true }, 'safe'),
			pullRequest: routineReach({ ...NONE, pullRequest: true }, 'safe'),
			shipSafe: routineReach({ ...NONE, ship: true }, 'safe'),
			shipFull: routineReach({ ...NONE, ship: true }, 'full'),
		}, {
			fix: ['read', 'local'],
			issues: ['read', 'externalReversible'],
			pullRequest: ['read', 'local', 'externalReversible'],
			shipSafe: ['read'],
			shipFull: ['read', 'local', 'externalIrreversible'],
		});
	});

	test('the hint lists the reachable effects', () => {
		assert.strictEqual(planHint({ ...NONE, fix: true }, 'safe'), 'With these permissions the agent can reach: read; local.');
	});

	test('parses recipients from a free text', () => {
		assert.deepStrictEqual(parseEmailRecipients('A@b.co, c@d.io;\n a@b.co\nnot-an-email\n'), ['a@b.co', 'c@d.io']);
	});
});
