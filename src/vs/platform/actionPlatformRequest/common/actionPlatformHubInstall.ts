/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IHubSkillInstallRequest {
	readonly slug: string;
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly plannedSha256: string;
}

export interface IHubSkillInstallResult {
	readonly path: string;
}

const SAFE_SLUG = /^[a-z0-9][a-z0-9._-]*$/i;

/** True for a slug that is one plain folder name. */
export function isSafeHubSlug(slug: string): boolean {
	return SAFE_SLUG.test(slug) && !slug.includes('..') && slug.length <= 128;
}

/** The reason a download must be refused, or undefined when the digests agree. */
export function hubDigestProblem(actual: string, planned: string, claimed: string | undefined, slug: string): string | undefined {
	if (actual !== planned.toLowerCase() || (claimed && claimed.toLowerCase() !== actual)) {
		return `sha256 mismatch for ${slug}: planned ${planned}, received ${actual}; nothing was written`;
	}

	return undefined;
}
