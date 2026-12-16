/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { pendingUpdateIndexes } from '../../common/actionPlatformLearnings.js';

suite('ActionPlatform learnings', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('only the updates nobody resolved are pending', () => {
		const update = { kind: 'add' as const, title: 't', body: 'b', tags: [] };

		assert.deepStrictEqual([
			pendingUpdateIndexes({ contextUpdates: [update, { ...update, resolution: 'saved' }, { ...update, resolution: 'discarded' }, update] }),
			pendingUpdateIndexes({}),
		], [[0, 3], []]);
	});
});
