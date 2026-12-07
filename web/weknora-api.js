(function () {
  'use strict';

  function camel(value) {
    if (Array.isArray(value)) return value.map(camel);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()), camel(item),
    ]));
  }

  function route(input, method, body) {
    const url = new URL(input, location.origin);
    const pathname = url.pathname;
    const query = url.search;
    let match;

    if (pathname === '/health') return { path: '/api/v1/system/info' };
    if (pathname === '/capabilities') return { path: '/api/v1/system/capabilities' };
    if (pathname === '/api/v1/search') {
      return {
        path: '/api/v1/knowledge-search',
        body: { query: body.query, knowledge_base_ids: body.knowledgeBaseIds, match_count: body.matchCount },
      };
    }
    if (pathname === '/api/v1/knowledge-bases' && method === 'POST') {
      const { embeddingModelId, ...fields } = body;
      return { path: pathname, body: { ...fields, embedding_model_id: embeddingModelId } };
    }
    if ((match = pathname.match(/^\/api\/v1\/knowledge-bases\/([^/]+)\/documents$/))) {
      const documents = `/api/v1/knowledge-bases/${match[1]}/knowledge`;
      return { path: method === 'POST' ? documents + '/file' : documents + '?page_size=100&page=' + (url.searchParams.get('page') || '1') };
    }
    if ((match = pathname.match(/^\/api\/v1\/documents\/([^/]+)(\/chunks|\/spans)?$/))) {
      return { path: match[2] === '/chunks' ? `/api/v1/chunks/${match[1]}${query}` : `/api/v1/knowledge/${match[1]}${match[2] || ''}` };
    }
    if (method === 'POST' && /^\/api\/v1\/knowledge\/[^/]+\/reparse$/.test(pathname)) return { path: pathname, body };
    if (method === 'GET' && /^\/api\/v1\/chunks\/by-id\/[\w-]+$/.test(pathname)) return { path: pathname };
    if ((match = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/messages$/))) {
      if (method === 'GET') return { path: `/api/v1/messages/${match[1]}/load${query}` };
      if (method === 'DELETE') return { path: pathname };
      if (method !== 'POST') return null;
      if (body.agentId) {
        return {
          path: `/api/v1/agent-chat/${match[1]}`,
          body: {
            query: body.query,
            knowledge_base_ids: body.knowledgeBaseIds,
            ...(body.knowledgeIds?.length ? { knowledge_ids: body.knowledgeIds } : {}),
            ...(body.mcpServiceIds?.length ? { mcp_service_ids: body.mcpServiceIds } : {}),
            channel: 'web',
            agent_id: body.agentId,
            agent_enabled: true,
          },
        };
      }
      return {
        path: `/api/v1/knowledge-chat/${match[1]}`,
        body: {
          query: body.query,
          knowledge_base_ids: body.knowledgeBaseIds,
          ...(body.knowledgeIds?.length ? { knowledge_ids: body.knowledgeIds } : {}),
          channel: 'api',
          ...(body.summaryModelId ? { summary_model_id: body.summaryModelId } : {}),
        },
      };
    }
    if (method === 'POST' && pathname.match(/^\/api\/v1\/sessions\/[^/]+\/stop$/)) {
      return { path: pathname, body: { message_id: body.messageId } };
    }
    if (/^\/api\/v1\/sessions\/[^/]+$/.test(pathname) && ['GET', 'PUT', 'DELETE'].includes(method)) {
      return { path: pathname, ...(method === 'PUT' ? { body: { title: body.title, description: body.description } } : {}) };
    }
    if (method === 'PUT' && /^\/api\/v1\/models\/[\w-]+\/credentials$/.test(pathname)) {
      return { path: pathname, body: { api_key: body.apiKey } };
    }
    if (method === 'POST' && /^\/api\/v1\/models\/[\w-]+\/debug$/.test(pathname)) return { path: pathname, body };
    if ((match = pathname.match(/^\/api\/v1\/knowledge-bases\/([^/]+)\/wiki\/(tree|pages\/.+)$/))) {
      const pages = `/api/v1/knowledgebase/${match[1]}/wiki/pages`;
      const slug = match[2] === 'tree' ? '' : decodeURIComponent(match[2].slice(6));
      if (slug.split('/').some((part) => part === '.' || part === '..')) return null;
      return { path: slug ? pages + '/' + slug.split('/').map(encodeURIComponent).join('/') : pages + '?page_size=100&page=' + (url.searchParams.get('page') || '1') };
    }
    if (method === 'GET' && pathname === '/api/v1/mcp-services') return { path: pathname };
    if (['/api/v1/models', '/api/v1/sessions', '/api/v1/knowledge-bases', '/api/v1/agents'].includes(pathname)) {
      return { path: pathname + query, body };
    }
    return null;
  }

  function reply(path, payload) {
    const pathname = path.split('?')[0];
    if (!payload || payload.error || payload.success === false || (payload.code !== undefined && payload.code !== 0)) {
      const message = [payload?.error?.message, payload?.message, payload?.msg, payload?.error]
        .find((value) => typeof value === 'string' && value.trim()) || '知识库请求失败';
      return { code: payload?.error?.code || 'WEKNORA_ERROR', message, requestId: payload?.request_id };
    }
    let data = camel(Object.hasOwn(payload, 'data') ? payload.data : payload);
    if (path === '/health') data = { status: 'ok', version: data.version, mode: 'Schanora', runtime: 'weknora' };
    if (path === '/api/v1/models?type=Embedding') {
      data = (Array.isArray(data) ? data : data?.items || []).filter((model) => model.type === 'Embedding');
    }
    if (path === '/api/v1/search') data = { items: data, meta: camel(payload.meta) };
    if (pathname === '/api/v1/agents') {
      const disabled = new Set(Array.isArray(payload.disabled_own_agent_ids) ? payload.disabled_own_agent_ids : []);
      data = (Array.isArray(data) ? data : [])
        .filter((agent) => agent?.id && agent.config?.agentMode === 'smart-reasoning' && !disabled.has(agent.id))
        .map(agentSummary);
    }
    if (path === '/api/v1/mcp-services') {
      data = (Array.isArray(data) ? data : [])
        .filter((service) => service?.id && service.enabled === true)
        .map(({ id, name, description }) => ({ id, name: name || id, description: description || '' }));
    }
    if (Array.isArray(data) && Number.isFinite(payload.total)) data = { items: data, total: payload.total };
    if (path.split('?')[0].endsWith('/wiki/tree')) data = { items: (data?.pages || []).map(wikiPage), total: data?.total };
    if (path.includes('/wiki/pages/')) data = wikiPage(data);
    return { code: 0, data, requestId: payload.request_id };
  }

  function wikiPage(page) {
    const sources = (page.sourceRefs || []).map((ref) => {
      const [knowledgeId, ...title] = ref.split('|');
      return { knowledgeId, title: title.join('|') };
    });
    return { ...page, type: page.pageType, sources };
  }

  function headers(input) {
    const token = localStorage.getItem('weknora_token');
    return token ? { ...input, Authorization: 'Bearer ' + token } : input;
  }

  function agentSummary({ id, name, description, isBuiltin, config }) {
    const fallback = isBuiltin === true && [
      'builtin-schanora-procedure', 'builtin-schanora-revision', 'builtin-schanora-troubleshooting',
      'builtin-schanora-quality', 'builtin-schanora-knowledge',
    ].includes(id);
    return {
      id, name: name || id, description: description || '', isBuiltin: isBuiltin === true,
      mcpMode: config.mcpSelectionMode || 'all',
      mcpIds: Array.isArray(config.mcpServices) ? config.mcpServices : [],
      modelConfigured: !!config.modelId, modelId: config.modelId || '',
      rerankModelId: config.rerankModelId || '', usesWorkspaceModelFallback: fallback,
      requiresRerank: !fallback && config.kbSelectionMode !== 'none'
        && (config.allowedTools == null || config.allowedTools.some((name) => ['search_knowledge', 'knowledge_search'].includes(name))),
    };
  }

  // Keep the native config verbatim: recursively translating keys would damage
  // template variables and nested MCP/tool settings when saving just one model.
  async function configureAgentModel(agentId, modelId, rerankModelId) {
    if (typeof agentId !== 'string' || !/^[\w-]+$/.test(agentId) || typeof modelId !== 'string' || !modelId.trim()) {
      throw new Error('请选择智能体和对话模型。');
    }
    if (rerankModelId !== undefined && (typeof rerankModelId !== 'string' || !rerankModelId.trim())) {
      throw new Error('请选择重排模型。');
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const path = '/api/v1/agents/' + encodeURIComponent(agentId);
    const read = async (method, body) => {
      const response = await fetch(path, {
        method, headers: headers({ Accept: 'application/json', 'Content-Type': 'application/json' }),
        ...(body ? { body: JSON.stringify(body) } : {}), signal: controller.signal, credentials: 'omit',
      });
      const payload = await response.json().catch(() => null);
      const envelope = reply(path, payload);
      if (!response.ok || envelope.code !== 0) {
        const message = response.status === 403 ? '当前账号无权配置这个智能体，请联系管理员。'
          : response.status === 401 ? '登录已过期，请重新登录后配置智能体。'
            : envelope.message || `智能体配置失败（HTTP ${response.status}）`;
        const error = new Error(message);
        error.code = 'AGENT_CONFIG_FAILED';
        error.status = response.status;
        throw error;
      }
      return payload.data;
    };
    try {
      const agent = await read('GET');
      if (agent?.id !== agentId || !agent.config || typeof agent.config !== 'object' || Array.isArray(agent.config)) {
        throw new Error('未能读取完整智能体配置，请刷新后重试。');
      }
      const updated = await read('PUT', {
        name: agent.name, description: agent.description || '', avatar: agent.avatar || '',
        config: {
          ...agent.config, model_id: modelId.trim(),
          ...(rerankModelId !== undefined ? { rerank_model_id: rerankModelId.trim() } : {}),
        },
      });
      if (updated?.id !== agentId || updated.config?.model_id !== modelId.trim()
        || (rerankModelId !== undefined && updated.config?.rerank_model_id !== rerankModelId.trim())) {
        throw new Error('服务未确认模型配置，请刷新后核对。');
      }
      return agentSummary(camel(updated));
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('配置请求超时，请刷新智能体列表核对后重试。');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  window.__SCHANORA_WEKNORA__ = { route, reply, headers, camel, configureAgentModel };
})();
