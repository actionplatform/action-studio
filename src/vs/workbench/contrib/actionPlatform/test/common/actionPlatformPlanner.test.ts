/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { auditComment, auditProblems, auditReport, parseAuditFindings, parsePlan } from '../../common/actionPlatformPlanner.js';

suite('ActionPlatform planner', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a plan keeps only presets of the catalog', () => {
		assert.deepStrictEqual([
			parsePlan('Sure: {"preset": "audit", "reason": " read only "}'),
			parsePlan('{"preset": "auto"}'),
			parsePlan('{"preset": "deployEverything"}'),
			parsePlan('not json'),
		], [{ preset: 'audit', reason: 'read only' }, undefined, undefined, undefined]);
	});

	test('findings are read from the marker line, normalized and capped', () => {
		const many = JSON.stringify(Array.from({ length: 30 }, (_, index) => ({ title: `Finding ${index}`, body: 'b' })));

		assert.deepStrictEqual([
			parseAuditFindings('Report\nAUDIT_FINDINGS: [{"title":" A ","severity":"HIGH","body":"x"},{"title":"B","severity":"nope","body":"y"},{"title":"","body":"z"}]').map(finding => [finding.title, finding.severity]),
			parseAuditFindings('no marker'),
			parseAuditFindings('AUDIT_FINDINGS: [broken'),
			parseAuditFindings(`AUDIT_FINDINGS: ${many}`).length,
		], [[['A', 'high'], ['B', 'medium']], [], [], 20]);
	});

	test('an audit is done only with a report and a valid findings line', () => {
		const report = 'Scope: the whole api. Method: read the code. Result: two problems.';

		assert.deepStrictEqual([
			auditProblems(`${report}\nAUDIT_FINDINGS: []`),
			auditProblems('Short\nAUDIT_FINDINGS: []').length,
			auditProblems(report).length,
			auditProblems(`${report}\nAUDIT_FINDINGS: [oops`).length,
			auditProblems('x').length,
		], [[], 1, 1, 1, 2]);
	});

	test('the report drops the findings line and the comment lists what was opened', () => {
		assert.deepStrictEqual([
			auditReport('Scope: api\nAUDIT_FINDINGS: []\nNO_CHANGES_NEEDED: done'),
			auditComment('Report', ['- #4 A'], 100),
			auditComment('x'.repeat(10), [], 4),
		], [
			'Scope: api',
			'Audit completed without code changes.\n\nReport\n\nFindings opened:\n- #4 A',
			'Audit completed without code changes.\n\nxxxx\n\n[report truncated]\n\nNo findings were opened.',
		]);
	});
});
