/**
 * Engineering task starters, shared by the browser and the DSH bundle.
 * A starter prepares an editable draft; it never sends a message or invents
 * engineering values. IDs must match the runtime's built-in agent registry.
 * The Schanora 0.9.0 runtime lets all five built-ins inherit workspace models.
 */
export const schanoraAgentScenarios = Object.freeze([
  {
    id: 'builtin-schanora-procedure',
    name: '工艺规程助手',
    description: '查工序、参数与验收要求，附上原文依据。',
    outputHint: '适用范围、操作要点、参数与出处、待确认事项',
    requiresModelSetup: false,
    fields: [
      { key: 'part', label: '料号或产品' },
      { key: 'process', label: '工序或工位' },
      { key: 'question', label: '需要核对的问题' },
    ],
    prompt: '请查找与以下对象相关的作业指导书，核对适用版本、操作要点及参数依据。\n料号或产品：【料号或产品】\n工序或工位：【工序或工位】\n需要核对的问题：【需要核对的问题】\n请保留单位、公差和原文出处，缺少的资料列为待确认。',
  },
  {
    id: 'builtin-schanora-revision',
    name: '图纸与版本核对',
    description: '对照两个明确版本，定位变化与待核实项目。',
    outputHint: '基准与目标、变更条目、影响对象、双侧出处',
    requiresModelSetup: false,
    fields: [
      { key: 'document', label: '料号或文档标识' },
      { key: 'baseline', label: '基准版本' },
      { key: 'target', label: '目标版本' },
    ],
    prompt: '请核对以下资料的两个版本。\n料号或文档标识：【料号或文档标识】\n基准版本：【基准版本】\n目标版本：【目标版本】\n请分别列出新增、删除、修改和无法判断的项目，给出旧值、新值与双方出处；图纸几何变化请列为需要原图核验。',
  },
  {
    id: 'builtin-schanora-troubleshooting',
    name: '设备故障排查',
    description: '按设备手册和历史记录整理检查顺序。',
    outputHint: '已知现象、可能原因、检查判据、来源与升级条件',
    requiresModelSetup: false,
    fields: [
      { key: 'equipment', label: '设备型号' },
      { key: 'symptom', label: '故障码或异常现象' },
      { key: 'condition', label: '出现工况' },
    ],
    prompt: '请依据设备手册和历史记录，整理以下故障的排查清单。\n设备型号：【设备型号】\n故障码或异常现象：【故障码或异常现象】\n出现工况：【出现工况】\n请区分已确认事实与可能原因，列出检查前提、顺序、判据、原文依据和需要升级处理的条件。',
  },
  {
    id: 'builtin-schanora-quality',
    name: '质量问题分析',
    description: '梳理异常证据、原因假设和验证计划。',
    outputHint: '问题事实、原因假设、支持与反对证据、验证计划',
    requiresModelSetup: false,
    fields: [
      { key: 'scope', label: '料号、批次或工序' },
      { key: 'defect', label: '缺陷现象' },
      { key: 'evidence', label: '已有记录或测量结果' },
    ],
    prompt: '请帮我整理以下质量问题的分析草稿。\n料号、批次或工序：【料号、批次或工序】\n缺陷现象：【缺陷现象】\n已有记录或测量结果：【已有记录或测量结果】\n请区分事实与原因假设，列出支持或反对证据、还缺的信息及验证办法。不要编造根因、改善指标或关闭结论。',
  },
  {
    id: 'builtin-schanora-knowledge',
    name: '工程资料整理',
    description: '把已有资料整理成带来源的知识条目草稿。',
    outputHint: '适用范围、术语与要点、资料出处、待补内容',
    requiresModelSetup: false,
    fields: [
      { key: 'topic', label: '整理主题' },
      { key: 'sources', label: '资料名称或范围' },
      { key: 'audience', label: '使用对象' },
    ],
    prompt: '请根据以下资料整理一份可审核的工程知识条目草稿。\n整理主题：【整理主题】\n资料名称或范围：【资料名称或范围】\n使用对象：【使用对象】\n请写清适用范围、必要术语、主要步骤或知识点、原文出处及待补资料。输出 Markdown 草稿，发布或保存由我审核后操作。',
  },
].map((scenario) => Object.freeze({
  ...scenario,
  fields: Object.freeze(scenario.fields.map((field) => Object.freeze(field))),
  requiredInputs: Object.freeze(scenario.fields.map((field) => field.label)),
})));

export function schanoraGetAgentScenario(id) {
  return schanoraAgentScenarios.find((scenario) => scenario.id === id) || null;
}

export function schanoraAgentStarter(id, values = {}) {
  const scenario = schanoraGetAgentScenario(id);
  if (!scenario) return '';
  const inputs = values && typeof values === 'object' ? values : {};
  // Replace the original template in one pass. Values may themselves contain
  // bracketed text, dollar signs or newlines and must be preserved literally.
  return scenario.prompt.replace(/【([^】]+)】/g, (placeholder, label) => {
    const field = scenario.fields.find((item) => item.label === label);
    if (!field || !Object.hasOwn(inputs, field.key)) return placeholder;
    const value = inputs[field.key];
    if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) return placeholder;
    return String(value).trim() || placeholder;
  });
}
