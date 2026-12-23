type Version = { version: string; draft: boolean };

/** The version shown first: the one asked for, then the default, then a published one. A draft is chosen on purpose. */
export function shownVersion<T extends Version>(operation: { defaultVersion: string | null; versions: T[] }, asked: string) {
  return operation.versions.find((item) => item.version === (asked || operation.defaultVersion))
    ?? operation.versions.find((item) => !item.draft)
    ?? operation.versions[0];
}

/** The name of an operation in plain words. Its engine, written in brackets by the manifest, follows a dash. */
export const operationName = (displayName: string | null | undefined, id: string) =>
  displayName ? displayName.replace(/\s*\(([^()]*)\)$/, ' — $1') : id;

/** The plain name first, the technical identifier in brackets. */
export const operationLabel = (displayName: string | null | undefined, id: string) =>
  displayName ? `${operationName(displayName, id)} (${id})` : id;
