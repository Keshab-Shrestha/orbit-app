#!/usr/bin/env node
// Offline only: inspect the same additionalContext builder that Codex requests use.
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { buildCodexAdditionalContext } from '../sidecar/src/provider/CodexDeveloperInstructions.ts';

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: 'fixture-model' },
    effort: { type: 'string' },
    browser: { type: 'boolean', default: false },
    device: { type: 'boolean', default: false },
    compare: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  console.log('pnpm tokens:footprint [--model NAME] [--effort LEVEL] [--browser] [--device] [--compare REPORT.json]\nOffline Orbit Codex instruction bytes and fingerprints. No provider calls, credentials or live state.');
  process.exit(0);
}
const fingerprint = (text) => createHash('sha256').update(text).digest('hex');
const context = buildCodexAdditionalContext({
  model: values.model,
  ...(values.effort === undefined ? {} : { reasoningEffort: values.effort }),
}, { browser: values.browser, device: values.device });
const sections = Object.entries(context).map(([name, entry]) => ({
  name,
  characters: [...entry.value].length,
  utf8Bytes: Buffer.byteLength(entry.value),
  fingerprint: fingerprint(entry.value),
}));
const contentUtf8Bytes = sections.reduce((sum, section) => sum + section.utf8Bytes, 0);
const report = {
  formatVersion: 1,
  scope: 'Orbit-authored Codex additionalContext only',
  excludes: ['native provider prompt', 'MCP tool schemas', 'personal configuration', 'project instructions', 'conversation history', 'tool results'],
  model: values.model,
  effort: values.effort ?? null,
  capabilities: { browser: values.browser, device: values.device },
  sections,
  contentUtf8Bytes,
  serializedUtf8Bytes: Buffer.byteLength(JSON.stringify(context)),
  fingerprint: fingerprint(JSON.stringify(context)),
  measuredTokens: null,
  measuredCacheReuse: null,
  measuredSavings: null,
};
if (values.compare !== undefined) {
  const previous = JSON.parse(readFileSync(values.compare, 'utf8'));
  if (previous.formatVersion !== 1 || previous.scope !== report.scope ||
      !Number.isFinite(previous.contentUtf8Bytes) || !Array.isArray(previous.sections)) {
    throw new Error('Expected a version-1 prompt footprint report.');
  }
  report.comparison = {
    sameModel: previous.model === report.model,
    contentUtf8BytesChange: contentUtf8Bytes - previous.contentUtf8Bytes,
    identicalContext: previous.fingerprint === report.fingerprint,
    changedSections: sections.filter((section) =>
      previous.sections.find((old) => old.name === section.name)?.fingerprint !== section.fingerprint,
    ).map((section) => section.name),
    removedSections: previous.sections.filter((old) =>
      !sections.some((section) => section.name === old.name),
    ).map((section) => section.name),
  };
}
console.log(JSON.stringify(report, null, 2));
