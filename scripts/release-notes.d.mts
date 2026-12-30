export declare function checkVersions(rootDir: string): { server: string; extension: string };
export declare function serverVersion(rootDir: string): string;
export declare function extractChangelogNotes(changelogText: string, version: string): string;
export declare function formatCommitLines(rawLines: string[]): string;
export declare function generateCommitNotes(rootDir: string, excludeTag?: string): string;
export declare function buildReleaseNotes(rootDir: string, version: string): string;
export declare function buildDraftSection(rootDir: string, version: string, date?: string): string;
export declare function buildSiteChangelog(changelogText: string): string;
