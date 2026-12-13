import assert from 'node:assert/strict'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import Tools from '@deepseek-ai/dsh-tools'
import { ToolEntries, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import * as plugin from '../lib/index.js'

// 官方 sandbox_permissions 描述与插件放宽后的描述 (与 inject-prompt.js 保持一致).
const OFFICIAL = 'The narrowest wider sandbox mode for a one-shot retry of the exact command the sandbox just denied; the retry asks the user for approval.'

function bashParameters() {
  return {
    type: 'object',
    properties: {
      command: { type: 'string' },
      sandbox_permissions: { type: 'string', description: OFFICIAL },
    },
  }
}

function tool(name) {
  return {
    name, description: name, parameters: bashParameters(),
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute(args) { return JSON.stringify(args) },
  }
}

async function setup(t) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const agent = { id: 'first', session: {} }
  const sections = []
  let project
  ctx.provide('systemPrompt', {
    tools(callback) { project = callback },
    getSectionOrder: () => 200,
    section(section) { sections.push(section) },
  })
  ctx.provide('agents', { list: () => [agent] })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write' }) })
  await ctx.plugin(Tools)
  const declare = () => project({ scope: agent, toolStep: ToolStep.capture(ctx.tools, agent) }).schemas
  const execute = async (name, args) => {
    const { results } = await ctx.tools.execute({
      agent, toolStep: ToolStep.capture(ctx.tools, agent), signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: 'call', name, arguments: JSON.stringify(args) }],
    })
    assert.equal(results[0].result.isError, false)
    return JSON.parse(results[0].result.value)
  }
  return { ctx, agent, sections, declare, execute }
}

test('加载时更新已有 Agent 的工具投影, 注册表替换和卸载后恢复原定义', async t => {
  const { ctx, sections, declare } = await setup(t)
  const unset = ctx.tools.setRoot(new ToolEntries('native'))
  const first = tool('bash')
  const unregister = ctx.tools.register(first)
  const fiber = await ctx.plugin(plugin)
  assert.equal(sections[0].order, 201)
  const field = first.parameters.properties.sandbox_permissions
  assert.notEqual(field.description, OFFICIAL)
  assert.equal(declare()[0].parameters.properties.sandbox_permissions.description, field.description)
  unset()
  assert.equal(field.description, OFFICIAL)
  ctx.tools.setRoot(new ToolEntries('replacement'))
  assert.notEqual(field.description, OFFICIAL)
  unregister()
  assert.equal(field.description, OFFICIAL)
  const replacement = tool('bash')
  ctx.tools.register(replacement)
  assert.notEqual(replacement.parameters.properties.sandbox_permissions.description, OFFICIAL)
  await fiber.dispose()
  assert.equal(replacement.parameters.properties.sandbox_permissions.description, OFFICIAL)
})

test('共享工具定义在最后一个 Agent 释放时还原, 不覆盖其他插件后写的说明', async t => {
  const { ctx, agent } = await setup(t)
  const fiber = await ctx.plugin(plugin)
  const second = { id: 'second' }
  await ctx.serial('agent/created', { agent: second })
  ctx.tools.setRoot(new ToolEntries('native'))
  const pwsh = tool('pwsh')
  ctx.tools.register(pwsh)
  const field = pwsh.parameters.properties.sandbox_permissions
  ctx.emit('agent/disposed', { agent })
  assert.notEqual(field.description, OFFICIAL)
  ctx.emit('agent/disposed', { agent: second })
  assert.equal(field.description, OFFICIAL)
  await ctx.serial('agent/created', { agent })
  field.description = 'custom'
  await fiber.dispose()
  assert.equal(field.description, 'custom')
})

test('真实工具调度保留合法升级请求, 同模式清理参数, 卸载后恢复原调用', async t => {
  const { ctx, execute } = await setup(t)
  ctx.tools.setRoot(new ToolEntries('native'))
  const fiber = await ctx.plugin(plugin)
  const args = { command: 'pwd', sandbox_permissions: 'workspace-write', justification: '' }
  for (const name of ['bash', 'pwsh', 'write', 'edit', 'apply_patch']) {
    ctx.tools.register(tool(name))
    assert.deepEqual(await execute(name, args), { command: 'pwd' })
    const wider = { ...args, sandbox_permissions: 'danger-full-access' }
    const normalized = await execute(name, wider)
    assert.equal(normalized.sandbox_permissions, wider.sandbox_permissions)
    assert.ok(normalized.justification.trim())
    wider.justification = 'reason'
    assert.deepEqual(await execute(name, wider), wider)
  }
  ctx.tools.register(tool('other'))
  assert.deepEqual(await execute('other', args), args)
  await fiber.dispose()
  assert.deepEqual(await execute('bash', args), args)
})
