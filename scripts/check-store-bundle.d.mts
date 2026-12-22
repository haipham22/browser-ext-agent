export interface Finding {
  file: string;
  line: number;
  rule: string;
  text: string;
}
export interface StorecheckReport {
  findings?: { severity: string; ruleId: string; file?: string; line?: number; rejectionCodes?: string[] }[];
  ruleErrors?: unknown[];
}
export declare const SANCTIONED_SINK: { file: string; rule: string; storecheckRule: string; count: number };
export declare function scanSource(file: string, text: string): Finding[];
export declare function applySanctioned(findings: Finding[]): { findings: Finding[]; notes: string[] };
export declare function scanManifest(manifest: {
  content_security_policy?: string | { extension_pages?: string; sandbox?: string };
}): Finding[];
export declare function judgeStorecheck(report: StorecheckReport): { blocking: string[]; notes: string[] };
