#!/usr/bin/env node
// ADR-182. Opt-in check of the delegation question against the real local Laya model. It is not part of CI and not run by any test.
// It reads the labelled set, asks Laya the same question the sidecar asks, and prints the accuracy. It reads only the set in the repository:
// no chat, no setting and nothing under ~/.orbit. Needs Laya at ~/laya (or ORBIT_LAYA_MCP) with its weights in the local cache.
//
//   node scripts/laya-delegation-eval.mjs
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLayaClient } from '../sidecar/src/decision/layaClient.ts';
import {
  DELEGATION_MIN_TEAM_PROBABILITY,
  LAYA_DELEGATION_QUESTION,
  MAX_DELEGATION_TASK_CHARS,
  parseLayaDelegation,
} from '../sidecar/src/decision/delegationTriage.ts';

const here = dirname(fileURLToPath(import.meta.url));
const items = JSON.parse(await readFile(join(here, '..', 'sidecar', 'src', 'decision', 'delegationEvalSet.json'), 'utf8'));
const laya = createLayaClient();

let right = 0;
let wrong = 0;
let unreadable = 0;
let notes = 0;
let falseNotes = 0;
const times = [];
try {
  for (const { task, truth } of items) {
    const started = Date.now();
    let parsed = { ok: false };
    try {
      const answers = await laya.predict({ task: task.slice(0, MAX_DELEGATION_TASK_CHARS) }, LAYA_DELEGATION_QUESTION);
      parsed = parseLayaDelegation(answers.size);
    } catch (error) {
      console.error(`Laya failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const ms = Date.now() - started;
    times.push(ms);
    const note = parsed.ok && parsed.size === 'team' && parsed.teamProbability >= DELEGATION_MIN_TEAM_PROBABILITY;
    if (note) notes += 1;
    if (!parsed.ok) unreadable += 1;
    else if (parsed.size === truth) right += 1;
    else wrong += 1;
    if (note && truth === 'alone') falseNotes += 1;
    const shown = parsed.ok ? `${parsed.size} (team ${parsed.teamProbability.toFixed(2)})` : 'unreadable';
    console.log(`${truth.padEnd(5)} -> ${shown.padEnd(18)} ${String(ms).padStart(6)} ms | ${task.slice(0, 70)}`);
  }
} finally {
  laya.close();
}
console.log(`right ${right}, wrong ${wrong}, unreadable ${unreadable} of ${items.length} (${Math.round((right / items.length) * 100)}% right)`);
console.log(`notes the sidecar would add: ${notes}, of them on a request labelled alone: ${falseNotes}`);
// The first call loads the model, so its time is not counted.
const warm = times.slice(1);
console.log(`mean time per call after the first: ${warm.length === 0 ? 0 : Math.round(warm.reduce((sum, ms) => sum + ms, 0) / warm.length)} ms`);
