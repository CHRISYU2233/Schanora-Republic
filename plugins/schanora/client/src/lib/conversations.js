/** Pure helpers shared by the browser and DSH workbench. */
export function schanoraFilterSessions(sessions, query) {
  const terms = String(query || '').normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return (sessions || []).filter((session) => {
    const text = `${session.title || ''} ${session.description || ''}`.normalize('NFKC').toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
}

export function schanoraConversationFilename(title) {
  return (String(title || 'Schanora-会话').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[.\s]+$/g, '').slice(0, 90) || 'Schanora-会话') + '.md';
}

export async function schanoraReadConversationPages(loadPage) {
  let cursor = '';
  let result = [];
  const seen = new Set();
  const cursors = new Set();
  for (let page = 0; page < 100; page++) {
    const items = await loadPage(cursor, 200);
    if (!Array.isArray(items)) throw new Error('无法读取完整会话，请稍后重试。');
    const fresh = items.filter((item) => item.id && !seen.has(item.id));
    fresh.forEach((item) => seen.add(item.id));
    result = fresh.concat(result);
    if (items.length < 200) return result;
    const before = items[0]?.createdAt;
    if (!fresh.length || !before || cursors.has(before)) throw new Error('会话分页没有前进，已停止导出，避免遗漏历史消息。');
    cursors.add(before);
    cursor = before;
  }
  throw new Error('会话过长，无法一次完整导出。');
}

export function schanoraConversationMarkdown(session, messages, agentNames = {}) {
  const line = (value) => String(value || '').replace(/[\r\n]+/g, ' ');
  const heading = (value) => line(value).replace(/[<>]/g, '');
  const sections = [`# ${heading(session?.title || 'Schanora 会话')}`, '由 Schanora 导出。工程参数请结合所列资料的版本与适用条件复核。'];
  for (const message of messages || []) {
    if (!message.content?.trim() && !message.refs?.length) continue;
    sections.push(`## ${message.role === 'user' ? '我' : heading(agentNames[message.agentId] || 'Schanora')}${message.createdAt ? ' · ' + line(message.createdAt) : ''}`);
    if (message.failed || message.stopped || message.streaming || message.pending || message.incomplete) sections.push(`> 状态：${message.failed ? '生成失败，以下内容可能不完整' : message.stopped ? '已停止，以下内容可能不完整' : message.pending ? '等待操作，尚未完成' : message.incomplete ? '服务记录为未完成，以下内容可能不完整' : '正在生成，以下内容不完整'}`);
    if (message.content) sections.push(message.content);
    if (message.failureMessage) sections.push('> ' + line(message.failureMessage));
    if (message.tools?.length) sections.push('已调用工具：' + message.tools.map(line).join('、'));
    if (message.failedTools?.length) sections.push('调用失败的工具：' + message.failedTools.map(line).join('、'));
    if (message.refs?.length) {
      sections.push('### 引用原文');
      message.refs.forEach((ref, index) => sections.push([
        `[${index + 1}] ${heading(ref.docTitle || ref.title || ref.knowledgeId || '资料')}`,
        ref.knowledgeId && `文档 ID：${line(ref.knowledgeId)}`,
        ref.chunkId && `分块 ID：${line(ref.chunkId)}`,
        ref.content && String(ref.content).split(/\r?\n/).map((part) => '> ' + part).join('\n'),
      ].filter(Boolean).join('\n\n')));
    }
  }
  return sections.join('\n\n') + '\n';
}
