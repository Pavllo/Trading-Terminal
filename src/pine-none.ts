// Stands in for the Pine runtime in builds without it.
export const available = false;
export interface LogLine { level: string; text: string }
export function installEngine(_log: (line: LogLine) => void, _resolveImport: (path: string) => string | null): void {}
