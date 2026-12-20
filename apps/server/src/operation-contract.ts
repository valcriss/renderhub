// Pure validation of operation manifests and job requests. No database, no local import.
import { readFileSync } from 'node:fs';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';

export type FieldError = { path: string; message: string };
export type OperationInput = { name: string; mimeTypes: string[]; required: boolean; multiple?: boolean };
export type OperationDefinition = {
  id: string;
  providerId: string;
  version: string;
  displayName: string;
  description?: string;
  parameterSchema: Record<string, unknown>;
  inputs: OperationInput[];
  outputs: OperationInput[];
  dependencies: { modelId: string; version: string }[];
  requirements: Record<string, unknown>;
  timeoutSeconds: number;
  mapping?: { parameter: string; nodeId: string; input: string }[];
  workflowAssetId?: string;
  workflow?: Record<string, { class_type: string; inputs: Record<string, unknown> }>;
};
export type JobRequest = {
  operationId: string;
  version?: string;
  externalId?: string;
  parameters: Record<string, unknown>;
  inputs?: Record<string, string | string[]>;
};

const contract = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../contracts/${name}.schema.json`, import.meta.url), 'utf8')) as object;
const contracts = new Ajv2020({ strict: false, allErrors: true });
const operationContract = contracts.compile(contract('operation'));
const jobContract = contracts.compile(contract('job-submit'));

const fieldErrors = (errors: ErrorObject[] | null | undefined, base = ''): FieldError[] =>
  (errors ?? []).map(({ instancePath, message, params }) => {
    // The offending key is the useful part of an additionalProperties error.
    const extra = (params as { additionalProperty?: string }).additionalProperty;
    return { path: `${base}${instancePath}${extra ? `/${extra}` : ''}`, message: message ?? 'is invalid' };
  });

// Administrator schemas are limited to these keywords: no $ref, no composition,
// nothing that opens an object to undeclared keys.
const COMMON = ['type', 'title', 'description', 'default', 'enum', 'const'];
const KEYWORDS: Record<string, string[]> = {
  object: ['properties', 'required', 'additionalProperties'],
  array: ['items', 'minItems', 'maxItems', 'uniqueItems'],
  string: ['minLength', 'maxLength', 'pattern'],
  number: ['minimum', 'maximum', 'multipleOf'],
  integer: ['minimum', 'maximum', 'multipleOf'],
  boolean: [],
};
const PROPERTY_NAME = /^[A-Za-z0-9._:-]{1,128}$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 8;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parameterValidator = (schema: object) =>
  // A new instance each time: Ajv caches compiled schemas by object identity.
  new Ajv2020({ strict: true, useDefaults: true, allErrors: true, validateSchema: false }).compile(schema);

function checkNode(node: unknown, path: string, depth: number, property: boolean, errors: FieldError[]) {
  const fail = (message: string, at = path) => errors.push({ path: at, message });
  if (!isObject(node)) return void fail('must be a schema object');
  if (depth > MAX_DEPTH) return void fail(`must not nest more than ${MAX_DEPTH} levels`);
  const type = node.type;
  const allowed = typeof type === 'string' && Object.hasOwn(KEYWORDS, type) ? KEYWORDS[type] : undefined;
  if (!allowed) return void fail('must declare a single supported type', `${path}/type`);
  for (const key of Object.keys(node)) {
    if (!COMMON.includes(key) && !allowed.includes(key)) fail('keyword is not allowed', `${path}/${key}`);
  }
  if ('default' in node && !property) fail('is only allowed on a property', `${path}/default`);
  const closed = 'enum' in node || 'const' in node;
  if ((type === 'number' || type === 'integer') && !closed
      && (typeof node.minimum !== 'number' || typeof node.maximum !== 'number')) {
    fail('must declare minimum and maximum');
  }
  if (type === 'string' && !closed && typeof node.maxLength !== 'number') fail('must declare maxLength');
  if (type === 'array') {
    if (typeof node.maxItems !== 'number') fail('must declare maxItems');
    checkNode(node.items, `${path}/items`, depth + 1, false, errors);
  }
  if (type === 'object') {
    if (node.additionalProperties !== false) fail('must be false', `${path}/additionalProperties`);
    const properties = node.properties ?? {};
    if (!isObject(properties)) return void fail('must be an object', `${path}/properties`);
    for (const [name, child] of Object.entries(properties)) {
      if (!PROPERTY_NAME.test(name) || RESERVED.has(name)) fail('property name is not allowed', `${path}/properties/${name}`);
      checkNode(child, `${path}/properties/${name}`, depth + 1, true, errors);
    }
    const required = node.required ?? [];
    if (!Array.isArray(required) || required.some((name) => typeof name !== 'string' || !Object.hasOwn(properties, name))) {
      fail('must list declared properties', `${path}/required`);
    }
  }
}

/** A default that the schema refuses would make every request that omits the value fail. */
function checkDefaults(node: Record<string, unknown>, path: string, errors: FieldError[]) {
  if ('default' in node) {
    const { default: value, ...schema } = node;
    if (!parameterValidator(schema)(structuredClone(value))) errors.push({ path: `${path}/default`, message: 'does not satisfy its own schema' });
  }
  for (const [name, child] of Object.entries((node.properties ?? {}) as Record<string, Record<string, unknown>>)) {
    checkDefaults(child, `${path}/properties/${name}`, errors);
  }
  if (isObject(node.items)) checkDefaults(node.items, `${path}/items`, errors);
}

function checkParameterSchema(schema: Record<string, unknown>): FieldError[] {
  const errors: FieldError[] = [];
  const base = '/parameterSchema';
  if (schema.type !== 'object') return [{ path: `${base}/type`, message: 'must be object' }];
  checkNode(schema, base, 0, false, errors);
  if (errors.length > 0) return errors;
  try {
    parameterValidator(schema);
    checkDefaults(schema, base, errors);
  } catch (error) {
    errors.push({ path: base, message: (error as Error).message });
  }
  return errors;
}

const duplicates = (values: string[]) => new Set(values).size !== values.length;

/** A provider that renders compositions reads them from a declared input. */
export const COMPOSITION_PROVIDER = 'remotion';
export const COMPOSITION_INPUT = 'composition';

export function checkCompositionInput(definition: OperationDefinition): FieldError[] {
  if (definition.providerId !== COMPOSITION_PROVIDER) return [];
  const input = definition.inputs.find((entry) => entry.name === COMPOSITION_INPUT);
  const errors: FieldError[] = [];
  if (!(input?.required && !input.multiple && input.mimeTypes.join() === 'application/json')) {
    errors.push({ path: '/inputs', message: `must declare a required single "${COMPOSITION_INPUT}" input of type application/json` });
  }
  if (definition.outputs.length !== 1 || definition.outputs[0]!.mimeTypes.join() !== 'video/mp4') {
    errors.push({ path: '/outputs', message: 'must be a single video/mp4 output' });
  }
  const properties = Object.keys((definition.parameterSchema?.properties ?? {}) as object);
  if (properties.some((name) => !['profile', 'encoder'].includes(name))) {
    errors.push({ path: '/parameterSchema', message: 'may only declare profile, encoder' });
  }
  return errors;
}

/** A provider whose operations are a closed list: each one fixes its command line. */
export const FFMPEG_PROVIDER = 'ffmpeg';

const VIDEO_IN = ['video/mp4', 'video/webm'];
const AUDIO_TYPES = ['audio/wav', 'audio/mpeg', 'audio/flac', 'audio/ogg'];
type Shape = {
  input: { name: string; types: string[]; multiple?: boolean };
  output: { name: string; types: string[]; multiple?: boolean };
  parameters: string[];
};
const FFMPEG_ACTIONS: Record<string, Shape> = {
  'video-convert': { input: { name: 'video', types: VIDEO_IN }, output: { name: 'video', types: ['video/mp4'] }, parameters: ['quality', 'encoder'] },
  'audio-convert': { input: { name: 'audio', types: AUDIO_TYPES }, output: { name: 'audio', types: AUDIO_TYPES }, parameters: ['format'] },
  'extract-audio': { input: { name: 'video', types: VIDEO_IN }, output: { name: 'audio', types: AUDIO_TYPES }, parameters: ['format'] },
  'extract-frames': {
    input: { name: 'video', types: VIDEO_IN }, output: { name: 'frames', types: ['image/png', 'image/jpeg'], multiple: true },
    parameters: ['everySeconds', 'maxFrames', 'format'],
  },
  'video-concat': {
    input: { name: 'videos', types: VIDEO_IN, multiple: true }, output: { name: 'video', types: ['video/mp4'] },
    parameters: ['width', 'height', 'fps', 'quality', 'encoder'],
  },
  'video-resize': {
    input: { name: 'video', types: VIDEO_IN }, output: { name: 'video', types: ['video/mp4'] },
    parameters: ['width', 'height', 'fit', 'quality', 'encoder'],
  },
};

// The first format is the one the agent takes when none is given.
const SOUNDS: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg' };
const FFMPEG_FORMATS: Record<string, Record<string, string>> = {
  'audio-convert': SOUNDS, 'extract-audio': SOUNDS, 'extract-frames': { png: 'image/png', jpeg: 'image/jpeg' },
};

/** The administrator may narrow types and limits, never add to what the agent knows. */
export function checkFfmpeg(definition: OperationDefinition): FieldError[] {
  if (definition.providerId !== FFMPEG_PROVIDER) return [];
  const action = definition.id.slice(FFMPEG_PROVIDER.length + 1);
  const shape = Object.hasOwn(FFMPEG_ACTIONS, action) ? FFMPEG_ACTIONS[action]! : undefined;
  if (!shape) return [{ path: '/id', message: `must be one of ${Object.keys(FFMPEG_ACTIONS).join(', ')}` }];
  const errors: FieldError[] = [];
  for (const kind of ['input', 'output'] as const) {
    const wanted = shape[kind];
    const declared = definition[`${kind}s`];
    const [entry] = declared;
    if (declared.length !== 1 || entry!.name !== wanted.name || !entry!.required
        || Boolean(entry!.multiple) !== Boolean(wanted.multiple) || entry!.mimeTypes.some((type) => !wanted.types.includes(type))) {
      errors.push({
        path: `/${kind}s`,
        message: `must be a required ${wanted.multiple ? 'multiple' : 'single'} "${wanted.name}" of type ${wanted.types.join(', ')}`,
      });
    }
  }
  const schema = (definition.parameterSchema.properties ?? {}) as Record<string, { enum?: unknown[] }>;
  // A format the client may pick must be a type the operation declares.
  const formats = FFMPEG_FORMATS[action];
  if (formats && !errors.length) {
    const chosen = schema.format?.enum ?? (schema.format ? Object.keys(formats) : [Object.keys(formats)[0]]);
    if (chosen.some((format) => !definition.outputs[0]!.mimeTypes.includes(formats[String(format)] ?? ''))) {
      errors.push({ path: '/outputs', message: 'must declare the type of every format the parameter accepts' });
    }
  }
  if (Object.keys(schema).some((name) => !shape.parameters.includes(name))) {
    errors.push({ path: '/parameterSchema', message: `may only declare ${shape.parameters.join(', ')}` });
  }
  return errors;
}

export const WORKFLOW_PROVIDER = 'comfyui';

/**
 * A workflow is written by the administrator. A client value only ever replaces
 * a literal the mapping names: never a link between nodes, never a new input.
 */
export function checkWorkflow(definition: OperationDefinition): FieldError[] {
  const { workflow, outputs } = definition;
  // Without a workflow no agent offers the operation: nothing to check.
  if (definition.providerId !== WORKFLOW_PROVIDER || !workflow) return [];
  const errors: FieldError[] = [];
  const fail = (path: string, message: string) => errors.push({ path, message });
  if (outputs.length !== 1 || !['image/png', 'video/mp4'].includes(outputs[0]!.mimeTypes.join())) {
    fail('/outputs', 'must be a single image/png or video/mp4 output, the kinds the adapter reads');
  }
  const mapping = definition.mapping ?? [];
  const properties = (definition.parameterSchema.properties ?? {}) as Record<string, { type?: unknown }>;
  mapping.forEach(({ parameter, nodeId, input }, index) => {
    const node = Object.hasOwn(workflow, nodeId) ? workflow[nodeId] : undefined;
    const path = `/mapping/${index}`;
    if (!node || !Object.hasOwn(node.inputs, input)) fail(path, 'must name an existing input of a workflow node');
    else if (typeof node.inputs[input] === 'object') fail(path, 'must not replace a link between nodes');
    const type = Object.hasOwn(properties, parameter) ? properties[parameter]!.type : undefined;
    if (type === 'object' || type === 'array') fail(path, 'must map a single value');
  });
  for (const input of definition.inputs) {
    if (input.multiple || !mapping.some((entry) => entry.parameter === input.name)) {
      fail('/inputs', 'each input must be a single file written into the workflow by the mapping');
    }
  }
  return errors;
}

/** A provider whose two operations write what was heard in a recording. */
export const WHISPER_PROVIDER = 'whisper';
const WHISPER_ACTIONS: Record<string, string> = {
  transcribe: 'transcript:application/json',
  'generate-subtitles': 'srt:application/x-subrip,vtt:text/vtt',
};

export function checkWhisper(definition: OperationDefinition): FieldError[] {
  if (definition.providerId !== WHISPER_PROVIDER) return [];
  const action = definition.id.slice(WHISPER_PROVIDER.length + 1);
  const wanted = Object.hasOwn(WHISPER_ACTIONS, action) ? WHISPER_ACTIONS[action]! : undefined;
  if (!wanted) return [{ path: '/id', message: `must be one of ${Object.keys(WHISPER_ACTIONS).join(', ')}` }];
  const errors: FieldError[] = [];
  const { inputs, outputs, dependencies = [], parameterSchema } = definition;
  const [audio] = inputs;
  if (inputs.length !== 1 || audio!.name !== 'audio' || !audio!.required || audio!.multiple
      || audio!.mimeTypes.some((type) => !AUDIO_TYPES.includes(type))) {
    errors.push({ path: '/inputs', message: `must be a required single "audio" of type ${AUDIO_TYPES.join(', ')}` });
  }
  if (outputs.map((output) => `${output.name}:${output.mimeTypes.join('|')}`).join() !== wanted
      || outputs.some((output) => !output.required || output.multiple)) {
    errors.push({ path: '/outputs', message: `must be ${wanted}` });
  }
  if (dependencies.length !== 1) errors.push({ path: '/dependencies', message: 'must name the one model to listen with' });
  if (Object.keys((parameterSchema.properties ?? {}) as object).length > 0) {
    errors.push({ path: '/parameterSchema', message: 'declares no parameter' });
  }
  return errors;
}

/** A provider that speaks with the voice profile of the application. */
export const SPEECH_PROVIDERS = ['qwen3tts', 'chatterbox'];
/** The reference recording, added by the server to the inputs of a job: never declared. */
export const VOICE_INPUT = 'voice.reference';

export function checkSpeech(definition: OperationDefinition): FieldError[] {
  if (!SPEECH_PROVIDERS.includes(definition.providerId)) return [];
  const { parameterSchema, inputs, outputs } = definition;
  const properties = (parameterSchema.properties ?? {}) as Record<string, { type?: unknown }>;
  const required = (parameterSchema.required ?? []) as string[];
  const errors: FieldError[] = [];
  for (const name of ['text', 'voiceProfileId']) {
    if (properties[name]?.type !== 'string' || !required.includes(name)) {
      errors.push({ path: '/parameterSchema', message: `must declare a required string "${name}"` });
    }
  }
  if (inputs.length > 0) errors.push({ path: '/inputs', message: 'must be empty: the voice profile gives the recording' });
  if (outputs.length !== 1 || outputs[0]!.mimeTypes.join() !== 'audio/wav') {
    errors.push({ path: '/outputs', message: 'must be a single audio/wav output' });
  }
  return errors;
}

/** Structure and safety of a manifest. It does not prove that the operation runs. */
export function checkDefinition(manifest: unknown): FieldError[] {
  if (!operationContract(manifest)) return fieldErrors(operationContract.errors);
  const definition = manifest as OperationDefinition;
  const errors: FieldError[] = [];
  const fail = (path: string, message: string) => errors.push({ path, message });
  if (!definition.id.startsWith(`${definition.providerId}.`)) fail('/id', 'must start with the provider id and a dot');
  if (definition.version.length > 64) fail('/version', 'must not exceed 64 characters');
  for (const kind of ['inputs', 'outputs'] as const) {
    if (duplicates(definition[kind].map((entry) => entry.name))) fail(`/${kind}`, 'names must be unique');
    if (definition[kind].some((entry) => entry.mimeTypes.some((type) => !/^[a-z]+\/[a-z0-9.+-]+$/.test(type)))) {
      fail(`/${kind}`, 'MIME types must be exact, without wildcard or parameter');
    }
  }
  errors.push(...checkCompositionInput(definition));
  errors.push(...checkWorkflow(definition));
  errors.push(...checkSpeech(definition));
  errors.push(...checkFfmpeg(definition));
  errors.push(...checkWhisper(definition));
  errors.push(...checkParameterSchema(definition.parameterSchema));
  const properties = definition.parameterSchema.properties;
  const declared = new Set([...Object.keys(isObject(properties) ? properties : {}), ...definition.inputs.map((input) => input.name)]);
  const mapping = definition.mapping ?? [];
  if (mapping.some((entry) => !declared.has(entry.parameter))) fail('/mapping', 'must only map declared parameters and inputs');
  if (duplicates(mapping.map((entry) => JSON.stringify([entry.nodeId, entry.input])))) fail('/mapping', 'must not write a node input twice');
  return errors;
}

export function checkJobRequest(body: unknown): FieldError[] {
  return jobContract(body) ? [] : fieldErrors(jobContract.errors);
}

/** Validates without coercion or removal, and returns a copy with the defaults applied. */
export function resolveParameters(schema: Record<string, unknown>, parameters: Record<string, unknown>) {
  const validate = parameterValidator(schema);
  const values = structuredClone(parameters);
  return { values, errors: validate(values) ? [] : fieldErrors(validate.errors, '/parameters') };
}

export function resolveInputs(declared: OperationInput[], given: Record<string, string | string[]>) {
  const errors: FieldError[] = [];
  const links: { name: string; position: number; assetId: string; mimeTypes: string[] }[] = [];
  for (const name of Object.keys(given)) {
    if (!declared.some((input) => input.name === name)) errors.push({ path: `/inputs/${name}`, message: 'is not an input of this operation' });
  }
  for (const { name, required, multiple, mimeTypes } of declared) {
    const value = Object.hasOwn(given, name) ? given[name] : undefined;
    const path = `/inputs/${name}`;
    if (value === undefined) {
      if (required) errors.push({ path, message: 'is required' });
    } else if (Array.isArray(value) && !multiple) {
      errors.push({ path, message: 'accepts a single asset' });
    } else {
      const ids = Array.isArray(value) ? value : [value];
      if (ids.length > 100) errors.push({ path, message: 'accepts at most 100 assets' });
      else links.push(...ids.map((assetId, position) => ({ name, position, assetId, mimeTypes })));
    }
  }
  return { links, errors };
}
