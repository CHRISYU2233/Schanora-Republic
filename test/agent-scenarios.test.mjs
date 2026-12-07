import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { schanoraAgentScenarios, schanoraGetAgentScenario, schanoraAgentStarter } from '../plugins/schanora/client/src/lib/agent-scenarios.js';

test('task starters point only to configured built-in agents, with unique IDs and editable inputs', async () => {
  const yaml = await readFile(new URL('../config/schanora-builtin-agents.yaml', import.meta.url), 'utf8');
  const backendIds = [...yaml.matchAll(/^  - id: (.+)$/gm)].map((match) => match[1].trim());
  const ids = schanoraAgentScenarios.map((scenario) => scenario.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, backendIds);
  for (const scenario of schanoraAgentScenarios) {
    assert.equal(schanoraGetAgentScenario(scenario.id), scenario);
    assert.equal(schanoraAgentStarter(scenario.id), scenario.prompt);
    assert.deepEqual([...scenario.prompt.matchAll(/【([^】]+)】/g)].map((match) => match[1]), scenario.requiredInputs);
    assert.equal(new Set(scenario.fields.map((field) => field.key)).size, scenario.fields.length);
  }
});

test('starter preserves engineering values and replacement syntax literally', () => {
  const result = schanoraAgentStarter('builtin-schanora-revision', {
    document: '  PN-$&-12  ', baseline: 'A\n扭矩 37 ± 2 N·m', target: 'B',
  });
  assert.match(result, /料号或文档标识：PN-\$&-12/);
  assert.match(result, /基准版本：A\n扭矩 37 ± 2 N·m/);
  assert.match(result, /目标版本：B/);
  assert.equal(result.includes('【'), false);
  const nested = schanoraAgentStarter('builtin-schanora-procedure', { part: '【工序或工位】', process: '装配' });
  assert.match(nested, /料号或产品：【工序或工位】\n工序或工位：装配/);
});

test('missing, inherited or malformed values remain explicit blanks while zero is retained', () => {
  const id = 'builtin-schanora-quality';
  const inherited = Object.assign(Object.create({ scope: 'not supplied' }), { defect: '', evidence: 0 });
  const result = schanoraAgentStarter(id, inherited);
  assert.match(result, /料号、批次或工序：【料号、批次或工序】/);
  assert.match(result, /缺陷现象：【缺陷现象】/);
  assert.match(result, /已有记录或测量结果：0/);
  for (const invalid of [null, undefined, 'text', { scope: NaN, defect: {}, evidence: Infinity }]) {
    assert.equal(schanoraAgentStarter(id, invalid), schanoraGetAgentScenario(id).prompt);
  }
  assert.equal(schanoraAgentStarter('missing'), '');
  assert.equal(schanoraGetAgentScenario('missing'), null);
});

test('agent starter configuration cannot be mutated by a composing panel', () => {
  assert.throws(() => schanoraAgentScenarios.push({}), TypeError);
  assert.throws(() => { schanoraAgentScenarios[0].fields[0].label = 'changed'; }, TypeError);
  assert.throws(() => { schanoraAgentScenarios[0].prompt = 'changed'; }, TypeError);
});

test('all shipped starters can inherit models and are registered in the runtime patch', async () => {
  const patch = await readFile(new URL('../patches/weknora-company-accounts.patch', import.meta.url), 'utf8');
  for (const scenario of schanoraAgentScenarios) {
    assert.equal(scenario.requiresModelSetup, false);
    assert.ok(patch.includes(scenario.id), scenario.id);
  }
});
