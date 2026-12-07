import assert from 'node:assert/strict';
import test from 'node:test';
import { schanoraFilterSessions, schanoraConversationFilename, schanoraConversationMarkdown, schanoraReadConversationPages } from '../plugins/schanora/client/src/lib/conversations.js';

test('session search matches all normalized words without modifying history', () => {
  const items = [{id: '1', title: 'ＳＯＰ－１２ 工艺', description: '热处理'}, {id: '2', title: 'SOP-13 工艺'}];
  assert.deepEqual(schanoraFilterSessions(items, 'sop-12 热处理'), [items[0]]);
  assert.equal(schanoraFilterSessions(items, '  ').length, 2);
  assert.equal(schanoraFilterSessions(items, 'absent').length, 0);
  assert.equal(items.length, 2);
});
test('conversation export retains evidence and incomplete answer status', () => {
  const markdown = schanoraConversationMarkdown({title:'工艺核对'}, [
    {role:'user', content:'核对扭矩'},
    {role:'assistant', content:'37 N·m', agentId:'a', stopped:true, tools:['search_knowledge'], failedTools:['read_document'], refs:[{docTitle:'SOP rev C', knowledgeId:'doc-1', chunkId:'chunk-2', content:'Torque: 37 N·m\nRevision C'}]},
  ], {a:'工艺规程助手'});
  for (const expected of ['# 工艺核对', '## 工艺规程助手', '已停止', 'search_knowledge', '调用失败的工具：read_document', 'SOP rev C', 'doc-1', 'chunk-2', '> Revision C']) assert.ok(markdown.includes(expected), expected);
  assert.ok(!markdown.includes('undefined'));
});
test('export filename cannot create paths and remains bounded', () => {
  assert.equal(schanoraConversationFilename('../工程:验收?'), '..-工程-验收-.md');
  assert.equal(schanoraConversationFilename(''), 'Schanora-会话.md');
  assert.ok(schanoraConversationFilename('标题'.repeat(100)).length <= 93);
});
test('persisted incomplete answers retain their status when no live message exists', () => {
  const markdown = schanoraConversationMarkdown({}, [{role:'assistant',content:'partial',incomplete:true}]);
  assert.match(markdown, /服务记录为未完成/);
  assert.match(markdown, /partial/);
});
test('history export paginates past the first 200 messages without silent truncation', async () => {
  const latest = Array.from({length:200}, (_,i)=>({id:String(i+5),createdAt:'2026-12-02T00:00:00Z'}));
  const earlier = Array.from({length:5}, (_,i)=>({id:String(i),createdAt:'2026-12-01T00:00:00Z'}));
  const calls = [];
  const result = await schanoraReadConversationPages(async (before, limit) => { calls.push([before,limit]); return before ? earlier : latest; });
  assert.equal(result.length,205);
  assert.deepEqual(result.map(item=>item.id),[...earlier,...latest].map(item=>item.id));
  assert.deepEqual(calls,[['',200],['2026-12-02T00:00:00Z',200]]);
  await assert.rejects(schanoraReadConversationPages(async ()=>latest), /分页没有前进/);
  await assert.rejects(schanoraReadConversationPages(async ()=>{throw new Error('network');}), /network/);
});
test('history cursors preserve RFC3339 nanosecond precision and varying decimal widths', async () => {
  const pages = ['2026-12-04T08:00:00.1Z','2026-12-04T08:00:00Z'].map((createdAt,p) => Array.from({length:200},(_,i)=>({id:`${p}-${i}`,createdAt})));
  const calls = [];
  const result = await schanoraReadConversationPages(async cursor => { calls.push(cursor); return pages[calls.length-1] || []; });
  assert.equal(result.length,400);
  assert.deepEqual(calls,['','2026-12-04T08:00:00.1Z','2026-12-04T08:00:00Z']);
});
