// 放宽模型看到的 bash / pwsh 提权说明.
//
// dsh 官方把 sandbox_permissions 描述成 "被沙箱拒绝之后的一次性重试", 于是
// 模型即使已经知道这次调用需要更宽权限, 也倾向先花一轮做沙箱试探, 拿一次注定
// 失败的调用换取提权资格. 这里做两件事:
//
// 1. 改写官方参数描述, 让模型在看参数时就知道第一次也可以带提权.
// 2. 提供一段独立段落文本, 由 index.js 注册进系统提示词, 不依赖官方文案的
//    逐字锚点, 官方改字后仍然成立.
//
// DSH 先捕获 ToolStep, 再装配提示词. 在活定义上维护可撤销的说明,
// 不替换工具身份, 也不覆盖执行宿主的路由或 PTC 注册表.
//
// "哪些命令需要提权" 由 user 的 AGENTS 与任务本身决定, 这里不重复规定.

const SHELL_TOOLS = ['bash', 'pwsh']

/**
 * 官方 sandbox_permissions 参数描述, 逐字来源: @deepseek-ai/dsh-sandbox 的
 * sandboxPermissionsDescription('command'), bash 与 pwsh 都用这一份.
 */
const OFFICIAL_RETRY_ONLY = 'The narrowest wider sandbox mode for a one-shot retry of the exact command the sandbox just denied; the retry asks the user for approval.'

/** 放宽后的描述: 已知需要更宽权限时不必先试探, 第一次就可以提权. */
const RELAXED_PERMISSIONS = 'The narrowest wider sandbox mode. Normally for a one-shot retry of the exact command the sandbox just denied, but also valid on a first attempt when the wider access is already known to be required; the request asks the user for approval.'

/** 注册进系统提示词的独立段落. */
export const ESCALATION_SECTION_TEXT = 'Escalation is not limited to retrying a denial. When you already know the command needs wider access, pass sandbox_permissions together with justification on the first attempt instead of spending a call on a probe the sandbox will deny.'

/**
 * 放宽一段参数描述. 官方文案漂移时原样返回, 不做半截替换.
 * @param {unknown} text
 * @returns {unknown}
 */
export function relaxPermissionsDescription(text) {
  if (typeof text !== 'string' || text === '') return text
  return text.replaceAll(OFFICIAL_RETRY_ONLY, RELAXED_PERMISSIONS)
}

/** 共享定义只改一次, 最后一个引用释放时再还原. */
export function registerShellGuidance(ctx) {
  const agents = new Set(ctx.agents.list())
  const owned = new Map()
  const warned = new Set()

  function reconcile() {
    const visible = new Map()
    for (const agent of agents) {
      try {
        for (const name of SHELL_TOOLS) {
          const field = ctx.tools.get(name, agent)?.parameters?.properties?.sandbox_permissions
          if (field && typeof field === 'object') visible.set(field, name)
        }
      } catch (error) {
        // 切换根注册表时旧根已经卸载, 等待下一次 tools/change.
        if (error?.code !== 'TOOL_REGISTRY_UNAVAILABLE') throw error
      }
    }
    for (const [field, { before, after }] of owned) {
      if (visible.has(field)) continue
      if (field.description === after) Reflect.set(field, 'description', before)
      owned.delete(field)
    }
    for (const [field, name] of visible) {
      const before = field.description
      if (typeof before === 'string' && before.includes(RELAXED_PERMISSIONS)) continue
      const after = relaxPermissionsDescription(before)
      if (before !== after && Reflect.set(field, 'description', after)) {
        owned.set(field, { before, after })
      } else if (!warned.has(name)) {
        warned.add(name)
        ctx.logger.warn('%s 的 sandbox_permissions 说明已变化或不可写, 未替换该字段. 独立提示段不受影响.', name)
      }
    }
  }

  ctx.effect(() => () => {
    agents.clear()
    reconcile()
  })
  ctx.on('agent/created', ({ agent }) => { agents.add(agent); reconcile() })
  ctx.on('agent/disposed', ({ agent }) => { agents.delete(agent); reconcile() })
  ctx.on('tools/change', reconcile)
  reconcile()
}
