#!/usr/bin/env node
// Valide un fichier JSON contre un schéma de ./schemas (sous-ensemble de JSON Schema, sans dépendance).
// Usage : node tools/valider.mjs <schema> <fichier.json>
//   <schema> : nom court (« planning ») ou chemin (« schemas/planning.schema.json »).
// Code de sortie 0 si valide, 1 sinon (erreurs listées).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMAS = process.env.MONMATIN_SCHEMAS ? resolve(process.env.MONMATIN_SCHEMAS) : resolve(dirname(fileURLToPath(import.meta.url)), '..', 'schemas');
const cache = new Map();

function loadSchema(file) {
  const p = file.includes('/') || file.includes('\\') ? resolve(file) : join(SCHEMAS, file.endsWith('.json') ? file : `${file}.schema.json`);
  if (!cache.has(p)) cache.set(p, JSON.parse(readFileSync(p, 'utf8')));
  return { schema: cache.get(p), file: p };
}

function resolveRef(ref, ctxFile) {
  const [filePart, pointer = ''] = ref.split('#');
  const file = filePart ? join(dirname(ctxFile), filePart) : ctxFile;
  const { schema } = loadSchema(file);
  let node = schema;
  for (const seg of pointer.split('/').filter(Boolean)) node = node[decodeURIComponent(seg)];
  if (node === undefined) throw new Error(`Référence introuvable : ${ref}`);
  return { node, file };
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const typeOk = (t, v) => t === typeOf(v) || (t === 'number' && typeof v === 'number');

export function validate(schema, value, ctxFile, path = '$', errors = []) {
  if (schema.$ref) {
    const r = resolveRef(schema.$ref, ctxFile);
    validate(r.node, value, r.file, path, errors);
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeOk(t, value))) {
      errors.push(`${path} : type ${typeOf(value)}, attendu ${types.join('|')}`);
      return errors;
    }
  }
  if ('const' in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${path} : doit valoir ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path} : « ${value} » hors de [${schema.enum.join(', ')}]`);
  if (typeof value === 'string') {
    if (schema.minLength && value.length < schema.minLength) errors.push(`${path} : chaîne trop courte`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path} : « ${value} » ne respecte pas ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path} : < ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path} : > ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path} : au moins ${schema.minItems} éléments`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path} : au plus ${schema.maxItems} éléments`);
    if (schema.items) value.forEach((v, i) => validate(schema.items, v, ctxFile, `${path}[${i}]`, errors));
  }
  if (typeOf(value) === 'object') {
    for (const k of schema.required || []) if (!(k in value)) errors.push(`${path} : champ « ${k} » manquant`);
    for (const [k, sub] of Object.entries(schema.properties || {})) if (k in value) validate(sub, value[k], ctxFile, `${path}.${k}`, errors);
  }
  return errors;
}

export function validateFile(schemaName, data) {
  const { schema, file } = loadSchema(schemaName);
  return validate(schema, data, file);
}

if (process.argv[1] && basename(process.argv[1]) === 'valider.mjs') {
  const [, , schemaName, jsonFile] = process.argv;
  if (!schemaName || !jsonFile) {
    console.error('Usage : node tools/valider.mjs <schema> <fichier.json>');
    process.exit(2);
  }
  const errors = validateFile(schemaName, JSON.parse(readFileSync(jsonFile, 'utf8')));
  if (errors.length) {
    console.error(`INVALIDE (${errors.length}) :\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  console.log(`OK : ${jsonFile} respecte ${schemaName}`);
}
