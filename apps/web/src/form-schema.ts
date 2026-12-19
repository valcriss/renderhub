// The form of an operation, built from its parameter schema. No React here.
// The server validates: nothing is corrected or clamped on this side.

export type Schema = {
  type?: string; title?: string; description?: string; default?: unknown; enum?: unknown[]; const?: unknown;
  properties?: Record<string, Schema>; required?: string[];
  minimum?: number; maximum?: number; multipleOf?: number; minLength?: number; maxLength?: number; pattern?: string;
};

export type Field = {
  name: string; label: string; help: string; required: boolean; schema: Schema;
  kind: 'choice' | 'text' | 'longtext' | 'number' | 'boolean' | 'json' | 'fixed';
};

/** What the fields hold, as typed. A choice holds the index of the chosen value. */
export type Values = Record<string, string>;

const kindOf = (schema: Schema): Field['kind'] => {
  if (schema.const !== undefined) return 'fixed';
  if (schema.enum) return 'choice';
  if (schema.type === 'boolean') return 'boolean';
  if (schema.type === 'number' || schema.type === 'integer') return 'number';
  if (schema.type === 'string') return (schema.maxLength ?? 0) > 200 ? 'longtext' : 'text';
  return 'json';
};

/** Required fields first: PostgreSQL does not keep the order the schema was written in. */
export const fieldsOf = (schema: Schema): Field[] => Object.entries(schema.properties ?? {}).map(([name, property]) => ({
  name,
  label: property.title ?? name,
  help: property.description ?? '',
  required: schema.required?.includes(name) ?? false,
  schema: property,
  kind: kindOf(property),
})).sort((one, other) => Number(other.required) - Number(one.required));

/** The declared defaults, shown so that the administrator sees what will be sent. */
export function initialValues(fields: Field[]): Values {
  const values: Values = {};
  for (const { name, kind, schema } of fields) {
    const given = schema.default;
    if (given === undefined) values[name] = '';
    else if (kind === 'choice') values[name] = String(schema.enum!.findIndex((item) => JSON.stringify(item) === JSON.stringify(given)));
    else if (kind === 'json') values[name] = JSON.stringify(given, null, 2);
    else values[name] = String(given);
  }
  return values;
}

/** The parameters to send, and the fields that cannot even be read. An empty field is left out. */
export function buildParameters(fields: Field[], values: Values) {
  const parameters: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const { name, kind, schema } of fields) {
    const raw = values[name] ?? '';
    if (kind === 'fixed') parameters[name] = schema.const;
    else if (raw === '') continue;
    else if (kind === 'choice') parameters[name] = schema.enum![Number(raw)];
    else if (kind === 'boolean') parameters[name] = raw === 'true';
    else if (kind === 'number') {
      if (Number.isFinite(Number(raw))) parameters[name] = Number(raw);
      else errors[name] = 'n’est pas un nombre';
    } else if (kind === 'json') {
      try {
        parameters[name] = JSON.parse(raw);
      } catch {
        errors[name] = 'n’est pas du JSON';
      }
    } else parameters[name] = raw;
  }
  return { parameters, errors };
}
