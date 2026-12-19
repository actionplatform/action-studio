/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { join } from '../../../base/common/path.js';
import { extract } from '../../../base/node/zip.js';
import { hubDigestProblem, IHubSkillInstallRequest, IHubSkillInstallResult, isSafeHubSlug } from '../common/actionPlatformHubInstall.js';

const MAX_BYTES = 5 * 1024 * 1024;

/** Verifies a hub skill package and replaces ~/.claude/skills/<slug> with it, through a staging folder. */
export async function installHubSkill(request: IHubSkillInstallRequest): Promise<IHubSkillInstallResult> {
	if (!request || typeof request.slug !== 'string' || !isSafeHubSlug(request.slug) || typeof request.content !== 'string') {
		throw new Error('Skill not allowed');
	}

	const archive = Buffer.from(request.content, 'base64');

	if (!archive.length || archive.length > MAX_BYTES) {
		throw new Error('The skill package is empty or too large');
	}

	const problem = hubDigestProblem(createHash('sha256').update(archive).digest('hex'), request.plannedSha256, request.sha256, request.slug);

	if (problem) {
		throw new Error(problem);
	}

	const skills = join(homedir(), '.claude', 'skills');
	const destination = join(skills, request.slug);
	const staging = join(skills, `.${request.slug}.hub-staging`);
	const archivePath = `${staging}.zip`;

	await fs.mkdir(skills, { recursive: true });
	await fs.rm(staging, { recursive: true, force: true });

	try {
		await fs.writeFile(archivePath, archive);
		await extract(archivePath, staging, {}, CancellationToken.None);
		await fs.rm(destination, { recursive: true, force: true });
		await fs.rename(staging, destination);
	} finally {
		await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
		await fs.rm(archivePath, { force: true }).catch(() => undefined);
	}

	return { path: destination };
}
