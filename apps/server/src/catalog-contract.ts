// Pure validation of provider and model manifests. No database, no local import.
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { FieldError } from './operation-contract.js';

export type CatalogKind = 'provider' | 'model';
export type ManifestFile = { url: string; relativePath: string; sha256: string; sizeBytes: number; extract?: boolean };
export type ProviderManifest = {
  providerId: string; version: string; adapter: string; platform: 'windows-x64' | 'server-linux';
  files: ManifestFile[]; dependencies: { name: string; version: string }[]; license: string; source: string;
  python?: { interpreter: string; requirements?: string; wheels?: string; imports?: string[] };
  node?: { interpreter: string; browser?: string; modules: { archive: string; path: string }[]; imports?: string[] };
};
export type ModelManifest = {
  id: string; providerId: string; version: string; files: ManifestFile[]; license: string; licenseEvidence: string;
  vramMiB?: number; ramMiB?: number; dependencies?: { modelId: string; version: string }[];
};

const DEFAULT_HOSTS = 'github.com,huggingface.co,download.pytorch.org,files.pythonhosted.org,nodejs.org,registry.npmjs.org,remotion.media';

/** Hosts a worker may download from. */
export const sourceHosts = (list = process.env.CATALOG_SOURCE_HOSTS || DEFAULT_HOSTS) =>
  new Set(list.split(',').map((host) => host.trim().toLowerCase()).filter(Boolean));

const contracts = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
const compile = (name: string) => contracts.compile(
  JSON.parse(readFileSync(new URL(`../../../contracts/${name}.schema.json`, import.meta.url), 'utf8')) as object,
);
const validators = { provider: compile('provider-manifest'), model: compile('model-manifest') };

// Names Windows refuses or interprets, whatever the extension.
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** A relative path that stays inside its directory on Windows and Linux. */
export function safeRelativePath(path: string) {
  return path.split('/').every((part) =>
    /^[A-Za-z0-9 ._+()-]{1,255}$/.test(part) && !/^\.{1,2}$/.test(part) && !/[. ]$/.test(part) && !DEVICE.test(part));
}

function checkUrl(value: string, path: string, hosts: Set<string>, errors: FieldError[]) {
  let url: URL | null = null;
  try {
    url = new URL(value);
  } catch { /* reported below */ }
  // A query or credentials could carry a secret into the catalogue.
  if (url?.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) {
    errors.push({ path, message: 'must be a plain https URL' });
  } else if (!hosts.has(url.hostname)) {
    errors.push({ path, message: 'host is not an approved source' });
  }
}

// Where npm puts a package, nested ones included: nothing else can be written to.
const PACKAGE = '(@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*';
const MODULE_PATH = new RegExp(`^node_modules/${PACKAGE}(/node_modules/${PACKAGE})*$`);

function checkNodeEnvironment({ node, files }: ProviderManifest, errors: FieldError[]) {
  if (!node) return;
  for (const field of ['interpreter', 'browser'] as const) {
    const value = node[field];
    if (value !== undefined && !safeRelativePath(value)) errors.push({ path: `/node/${field}`, message: 'is not a safe path' });
  }
  const listed = new Set(files.map((file) => file.relativePath));
  const seen = new Set<string>();
  node.modules.forEach(({ archive, path }, index) => {
    const at = `/node/modules/${index}`;
    if (!listed.has(archive)) errors.push({ path: `${at}/archive`, message: 'is not one of the files' });
    if (!MODULE_PATH.test(path) || seen.has(path)) errors.push({ path: `${at}/path`, message: 'is not a package folder, or is used twice' });
    seen.add(path);
  });
}

/** Errors of a manifest in its draft form, as imported by the administrator. */
export function checkManifest(kind: CatalogKind, body: unknown, hosts = sourceHosts()): FieldError[] {
  const validate = validators[kind];
  if (!validate(body)) {
    return (validate.errors ?? []).map((error) => ({ path: error.instancePath, message: error.message ?? 'is invalid' }));
  }
  const manifest = body as ModelManifest & ProviderManifest & { status?: string; approved?: boolean };
  const errors: FieldError[] = [];
  if (kind === 'model' && manifest.status !== 'draft') errors.push({ path: '/status', message: 'must be draft' });
  if (kind === 'provider' && manifest.approved !== false) errors.push({ path: '/approved', message: 'must be false' });
  if (kind === 'provider') checkUrl(manifest.source, '/source', hosts, errors);
  if (kind === 'model') {
    for (const field of ['license', 'licenseEvidence'] as const) {
      if (!manifest[field].trim()) errors.push({ path: `/${field}`, message: 'is required' });
    }
  }
  const seen = new Set<string>();
  manifest.files.forEach((file, index) => {
    const path = `/files/${index}`;
    checkUrl(file.url, `${path}/url`, hosts, errors);
    if (!safeRelativePath(file.relativePath)) errors.push({ path: `${path}/relativePath`, message: 'is not a safe path' });
    // Windows would write two such files into one.
    const key = file.relativePath.toLowerCase();
    if (seen.has(key)) errors.push({ path: `${path}/relativePath`, message: 'is used twice' });
    seen.add(key);
    // Only what the agent knows how to unpack.
    if (file.extract && !/\.(zip|tar\.gz)$/i.test(file.relativePath)) {
      errors.push({ path: `${path}/extract`, message: 'only a .zip or .tar.gz file can be extracted' });
    }
  });
  if (kind === 'provider') {
    checkNodeEnvironment(manifest, errors);
    for (const field of ['interpreter', 'requirements', 'wheels'] as const) {
      const value = manifest.python?.[field];
      if (value !== undefined && !safeRelativePath(value)) {
        errors.push({ path: `/python/${field}`, message: 'is not a safe path' });
      }
    }
  }
  return errors;
}
