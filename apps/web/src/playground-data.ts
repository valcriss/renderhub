type Version = { version: string; draft: boolean };

/** The version shown first: the one asked for, then the default, then a published one. A draft is chosen on purpose. */
export function shownVersion<T extends Version>(operation: { defaultVersion: string | null; versions: T[] }, asked: string) {
  return operation.versions.find((item) => item.version === (asked || operation.defaultVersion))
    ?? operation.versions.find((item) => !item.draft)
    ?? operation.versions[0];
}
