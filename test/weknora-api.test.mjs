import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const window = {};
const origin = 'http://127.0.0.1:8080';
const source = await readFile(new URL('../web/weknora-api.js', import.meta.url), 'utf8');
runInNewContext(source, { window, location: { origin }, URL, Object, Array });
const { route, reply } = window.__SCHANORA_WEKNORA__;
const plain = (value) => JSON.parse(JSON.stringify(value));

test('selected agents run through the native agent API with the requested library scope', () => {
  const path = '/api/v1/sessions/test-session/messages';
  const body = { query: 'Find the tolerance', knowledgeBaseIds: ['engineering'] };
  const references = { knowledgeIds: ['doc-1'], mcpServiceIds: ['spec-revisions'] };
  assert.deepEqual(plain(route(path, 'POST', { ...body, ...references, agentId: 'agent-1' })), {
    path: '/api/v1/agent-chat/test-session',
    body: {
      query: body.query, knowledge_base_ids: ['engineering'], knowledge_ids: ['doc-1'],
      mcp_service_ids: ['spec-revisions'], channel: 'web', agent_id: 'agent-1', agent_enabled: true,
    },
  });
  assert.equal(route(path, 'POST', { ...body, ...references }).body.mcp_service_ids, undefined);
  assert.deepEqual(plain(route(path, 'POST', body)), {
    path: '/api/v1/knowledge-chat/test-session',
    body: { query: body.query, knowledge_base_ids: ['engineering'], channel: 'api' },
  });
  assert.deepEqual(plain(route(path, 'POST', { ...body, summaryModelId: 'chat-model-2' })), {
    path: '/api/v1/knowledge-chat/test-session',
    body: { query: body.query, knowledge_base_ids: ['engineering'], channel: 'api', summary_model_id: 'chat-model-2' },
  });
  assert.equal(route(path, 'POST', { ...body, agentId: 'agent-1', summaryModelId: 'chat-model-2' }).body.summary_model_id, undefined);
  assert.deepEqual(plain(route('/api/v1/sessions/test-session/stop', 'POST', { messageId: 'turn-1' })), {
    path: '/api/v1/sessions/test-session/stop',
    body: { message_id: 'turn-1' },
  });
  assert.equal(route('/api/v1/chunks/by-id/chunk-1', 'GET').path, '/api/v1/chunks/by-id/chunk-1');
  assert.equal(route('/api/v1/chunks/by-id/chunk-1', 'DELETE'), null);
});

test('the picker lists available smart-reasoning agents and omits disabled agents and configuration', () => {
  const path = '/api/v1/agents';
  assert.equal(route(path, 'GET').path, path);
  const agent = (id, mode, configuration = {}) => ({
    id, name: id, config: { agent_mode: mode, system_prompt: 'private config', ...configuration },
  });
  const result = reply(path, {
    success: true,
    data: [
      agent('builtin-smart-reasoning', 'smart-reasoning'),
      agent('custom', 'smart-reasoning', { model_id: 'test-model', mcp_selection_mode: 'selected', mcp_services: ['mcp-1'] }),
      agent('disabled', 'smart-reasoning'),
      agent('builtin-quick-answer', 'quick-answer'),
    ],
    disabled_own_agent_ids: ['disabled'],
  });
  assert.deepEqual(plain(result.data), [
    { id: 'builtin-smart-reasoning', name: 'builtin-smart-reasoning', description: '', isBuiltin: false,
      mcpMode: 'all', mcpIds: [], modelConfigured: false, modelId: '', rerankModelId: '',
      usesWorkspaceModelFallback: false, requiresRerank: true },
    { id: 'custom', name: 'custom', description: '', isBuiltin: false,
      mcpMode: 'selected', mcpIds: ['mcp-1'], modelConfigured: true, modelId: 'test-model', rerankModelId: '',
      usesWorkspaceModelFallback: false, requiresRerank: true },
  ]);
  assert.equal(reply(path, { success: false, error: { message: 'denied' } }).message, 'denied');
});

test('session rename and clearing history target native writes without reusing the history reader', () => {
  assert.deepEqual(plain(route('/api/v1/sessions/session-1', 'PUT', { title: '工艺参数核对', knowledgeBaseIds: ['ignored'] })), {
    path: '/api/v1/sessions/session-1', body: { title: '工艺参数核对' },
  });
  assert.deepEqual(plain(route('/api/v1/sessions/session-1', 'PUT', { title: '新标题', description: '原会话用途' })), {
    path: '/api/v1/sessions/session-1', body: { title: '新标题', description: '原会话用途' },
  });
  assert.deepEqual(plain(route('/api/v1/sessions/session-1', 'DELETE')), { path: '/api/v1/sessions/session-1' });
  assert.deepEqual(plain(route('/api/v1/sessions/session-1/messages', 'DELETE')), { path: '/api/v1/sessions/session-1/messages' });
  assert.equal(route('/api/v1/sessions/session-1/messages', 'PATCH', {}), null);
  assert.deepEqual(plain(route('/api/v1/sessions/session-1/messages?limit=80&before_time=2026-12-01', 'GET')), {
    path: '/api/v1/messages/session-1/load?limit=80&before_time=2026-12-01',
  });
});

test('agent summaries retain useful guidance and distinguish workspace fallback from required setup', () => {
  const agent = (id, config = {}) => ({
    id, is_builtin: true, description: '核对资料中的单位与版本',
    config: { agent_mode: 'smart-reasoning', allowed_tools: ['search_knowledge'], ...config },
  });
  const result = reply('/api/v1/agents?creator=mine', { success: true, data: [
    agent('builtin-schanora-procedure'), agent('custom-quality'),
    agent('wiki-only', { allowed_tools: ['wiki_search', 'wiki_read_page'] }),
    agent('no-kb', { kb_selection_mode: 'none' }), agent('no-tools', { allowed_tools: [] }),
  ] }).data;
  assert.equal(result[0].description, '核对资料中的单位与版本');
  assert.equal(result[0].isBuiltin, true);
  assert.equal(result[0].usesWorkspaceModelFallback, true);
  assert.equal(result[0].modelConfigured, false);
  assert.equal(result[0].requiresRerank, false);
  assert.equal(result[1].usesWorkspaceModelFallback, false);
  assert.equal(result[1].requiresRerank, true);
  assert.equal(result[2].requiresRerank, false);
  assert.equal(result[3].requiresRerank, false);
  assert.equal(result[4].requiresRerank, false);
  assert.equal(Object.hasOwn(result[0], 'config'), false);
  for (const id of ['builtin-schanora-quality', 'builtin-schanora-knowledge']) {
    const item = reply('/api/v1/agents', { success: true, data: [agent(id)] }).data[0];
    assert.equal(item.usesWorkspaceModelFallback, true);
    assert.equal(item.requiresRerank, false);
  }
});

test('unexpected structured errors always produce renderable feedback', () => {
  assert.equal(reply('/api/v1/agents', { success: false, error: { details: { field: 'model_id' } } }).message, '知识库请求失败');
  assert.equal(reply('/api/v1/agents', { success: false, error: 'Model unavailable' }).message, 'Model unavailable');
});

function withAgentFetch(fetch) {
  const window = {};
  runInNewContext(source, {
    window, location: { origin }, URL, Object, Array, AbortController, setTimeout, clearTimeout, fetch,
    localStorage: { getItem: () => 'test-session-token' },
  });
  return window.__SCHANORA_WEKNORA__.configureAgentModel;
}
const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });

test('inline model setup preserves the entire native configuration and avatar, including tool parameter keys', async () => {
  const original = {
    id: 'engineering-agent', name: '现场排查', description: '按原文核对', avatar: 'gear',
    config: {
      agent_mode: 'smart-reasoning', system_prompt: 'Find {{part_number}}', model_id: 'old-model',
      rerank_model_id: 'old-rerank', temperature: 0.2, allowed_tools: ['search_knowledge'],
      knowledge_bases: ['manuals'], kb_selection_mode: 'selected',
      mcp_selection_mode: 'selected', mcp_services: ['revision-check'],
      custom_context: { part_number: 'keep_snake_case', line_id: 12 },
    },
  };
  const calls = [];
  const configure = withAgentFetch(async (url, options) => {
    calls.push({ url, options });
    assert.equal(url, '/api/v1/agents/engineering-agent');
    assert.equal(options.headers.Authorization, 'Bearer test-session-token');
    if (options.method === 'GET') return response({ success: true, data: original });
    const saved = JSON.parse(options.body);
    assert.deepEqual(saved, {
      name: original.name, description: original.description, avatar: original.avatar,
      config: { ...original.config, model_id: 'new-model', rerank_model_id: 'new-rerank' },
    });
    return response({ success: true, data: { ...original, ...saved } });
  });
  const result = await configure(original.id, ' new-model ', 'new-rerank');
  assert.equal(result.modelId, 'new-model');
  assert.equal(result.rerankModelId, 'new-rerank');
  assert.equal(result.modelConfigured, true);
  assert.deepEqual(calls.map((call) => call.options.method), ['GET', 'PUT']);
  assert.equal(original.config.model_id, 'old-model');
});

test('changing only the chat model retains the configured reranker', async () => {
  const agent = { id: 'agent-1', name: 'Agent', config: { model_id: 'old', rerank_model_id: 'rerank-1' } };
  const configure = withAgentFetch(async (_url, options) => {
    if (options.method === 'GET') return response({ success: true, data: agent });
    const saved = JSON.parse(options.body);
    assert.equal(saved.config.rerank_model_id, 'rerank-1');
    return response({ success: true, data: { ...agent, ...saved } });
  });
  assert.equal((await configure(agent.id, 'new')).rerankModelId, 'rerank-1');
});

test('inline model setup does not write on failed or mismatched reads, or silently accept ignored updates', async () => {
  for (const status of [401, 403]) {
    let writes = 0;
    const configure = withAgentFetch(async (_url, options) => {
      if (options.method !== 'GET') writes++;
      return response({ success: false, error: { message: 'denied' } }, status);
    });
    await assert.rejects(configure('agent-1', 'model-1'), status === 401 ? /登录已过期/ : /无权配置/);
    assert.equal(writes, 0);
  }
  let calls = 0;
  const mismatch = withAgentFetch(async () => {
    calls++;
    return response({ success: true, data: { id: 'other-agent', config: {} } });
  });
  await assert.rejects(mismatch('agent-1', 'model-1'), /完整智能体配置/);
  assert.equal(calls, 1);
  const ignored = withAgentFetch(async () => response({ success: true, data: { id: 'agent-1', config: { model_id: 'old' } } }));
  await assert.rejects(ignored('agent-1', 'model-1'), /未确认模型配置/);
  await assert.rejects(mismatch('../agent-1', 'model-1'), /请选择智能体/);
  await assert.rejects(mismatch('agent-1', ''), /请选择智能体/);
  await assert.rejects(mismatch('agent-1', 'model-1', ''), /请选择重排模型/);
  assert.equal(calls, 1);
});

test('the chat plugin picker exposes enabled services as names and descriptions', () => {
  const path = '/api/v1/mcp-services';
  assert.equal(route(path, 'GET').path, path);
  assert.equal(route(path, 'POST'), null);
  assert.deepEqual(plain(reply(path, { success: true, data: [
    { id: 'mcp-1', name: 'Revision lookup', description: 'Read published revision metadata', enabled: true, url: 'http://test.local/mcp' },
    { id: 'mcp-2', name: 'Paused', enabled: false },
  ] }).data), [{ id: 'mcp-1', name: 'Revision lookup', description: 'Read published revision metadata' }]);
});

test('model credential changes and diagnostics use the native WeKnora endpoints', () => {
  const credentials = '/api/v1/models/model-1/credentials';
  assert.equal(route(credentials, 'GET'), null);
  assert.deepEqual(plain(route(credentials, 'PUT', { apiKey: 'test-value' })), {
    path: credentials,
    body: { api_key: 'test-value' },
  });
  const debug = '/api/v1/models/model-1/debug';
  const form = new FormData();
  form.set('input', 'Model connection sample');
  assert.equal(route(debug, 'POST', form).body, form);
  assert.equal(route(debug, 'GET'), null);
});

test('reparsing an existing document uses the native action and preserves its ID', () => {
  const path = '/api/v1/knowledge/doc-1/reparse';
  assert.deepEqual(plain(route(path, 'POST', {})), { path, body: {} });
  assert.equal(route(path, 'GET'), null);
});
