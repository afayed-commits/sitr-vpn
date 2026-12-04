'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileExists, findExecutable } = require('../util');

const SOURCE = {
  BUNDLED: 'bundled',
  SYSTEM: 'system',
  CUSTOM: 'custom',
};

/**
 * يبحث عن مجلد المحرّكات المدمجة. في النسخة المثبّتة يكون داخل
 * resources/engines، وفي التطوير داخل vendor/engines.
 * SITR_ENGINE_ROOT مخصّص للاختبارات فقط.
 */
function bundledEnginesRoot() {
  const roots = [];
  if (process.env.SITR_ENGINE_ROOT) roots.push(path.resolve(process.env.SITR_ENGINE_ROOT));
  if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'engines'));
  roots.push(path.resolve(__dirname, '..', '..', '..', 'vendor', 'engines'));
  return roots.find((candidate) => {
    try {
      return fs.statSync(candidate).isDirectory();
    } catch {
      return false;
    }
  }) || null;
}

function bundledEnginePath(kind, exeName) {
  const root = bundledEnginesRoot();
  if (!root) return null;
  const candidate = path.join(root, kind, exeName);
  return fileExists(candidate) ? candidate : null;
}

/**
 * يحدّد المحرّك بالأولوية: مسار المستخدم الصريح، ثم النسخة المدمجة، ثم
 * التثبيت النظامي أو PATH. يعيد { path, source } أو null.
 */
async function resolveEngine({ kind, exeName, explicit, systemCandidates = [], pathNames = [] }) {
  if (explicit && fileExists(explicit)) {
    return { path: explicit, source: SOURCE.CUSTOM };
  }
  const bundled = bundledEnginePath(kind, exeName);
  if (bundled) return { path: bundled, source: SOURCE.BUNDLED };
  const system = await findExecutable(systemCandidates, pathNames);
  if (system) return { path: system, source: SOURCE.SYSTEM };
  return null;
}

function engineManifest() {
  const root = bundledEnginesRoot();
  if (!root) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'ENGINES.json'), 'utf8'));
  } catch {
    return null;
  }
}

module.exports = {
  SOURCE,
  bundledEnginesRoot,
  bundledEnginePath,
  resolveEngine,
  engineManifest,
};
