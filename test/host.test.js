import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../lib/index.js'

// 官方 sandbox_permissions 描述与插件放宽后的描述 (与 inject-prompt.js 保持一致).
const OFFICIAL = 'The narrowest wider sandbox mode for a one-shot retry of the exact command the sandbox just denied; the retry asks the user for approval.'
const RELAXED = 'The narrowest wider sandbox mode. Normally for a one-shot retry of the exact command the sandbox just denied, but also valid on a first attempt when the wider access is already known to be required; the request asks the user for approval.'

function bashParameters() {
  return {
    type: 'object',
    properties: {
      command: { type: 'string' },
      sandbox_permissions: { type: 'string', description: OFFICIAL },
    },
  }
}

function createCtx({ provideSystemPrompt = true } = {}) {
  const sections = []
  const events = []
  const listeners = new Map()
  // agent 平面上的工具: scope -> 工具名 -> 定义.
  const agentTools = new Map()

  const ctx = {
    inject(dependencies, callback) {
      if (dependencies.includes('systemPrompt') && !provideSystemPrompt) return
      callback({
        inject: ctx.inject,
        on: ctx.on,
        get: ctx.get,
        systemPrompt: dependencies.includes('systemPrompt')
          ? {
            section(section) {
              sections.push(section)
              return () => {}
            },
            getSectionOrder(name) {
              return name === 'TOOL_PWSH' ? 200 : 0
            },
          }
          : undefined,
        tools: dependencies.includes('tools') ? ctx.tools : undefined,
      })
    },
    on(event, listener) {
      events.push(event)
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {}
    },
    get(name) {
      if (name === 'tools') return ctx.tools
      return undefined
    },
    tools: {
      get(name, scope) {
        if (scope !== undefined && scope !== null && typeof scope === 'object') {
          return agentTools.get(scope)?.get(name)
        }
        return undefined
      },
    },
  }

  return {
    ctx,
    sections,
    events,
    emit(event, payload) {
      for (const listener of listeners.get(event) ?? []) listener(payload)
    },
    setAgentTool(scope, name, definition) {
      const layer = agentTools.get(scope) ?? new Map()
      layer.set(name, definition)
      agentTools.set(scope, layer)
    },
    /** 走一次 system-prompt/assemble; next() 原样返回传入的载荷. */
    async assemble(presentation, context = {}) {
      const listener = (listeners.get('system-prompt/assemble') ?? [])[0]
      assert.ok(listener, 'assemble listener must be registered')
      return listener(presentation, context, async () => presentation)
    },
  }
}

test('apply 不直接读 ctx.systemPrompt, 避免 without inject 抛错', () => {
  const { ctx, sections, events } = createCtx({ provideSystemPrompt: false })
  apply(ctx)
  assert.deepEqual(sections, [])
  assert.deepEqual(events, ['tools/change', 'agent/created', 'system-prompt/assemble', 'tools/execute'])
})

test('有 systemPrompt 时把提权段落挂到 TOOL_PWSH 后面', () => {
  const { ctx, sections } = createCtx()
  apply(ctx)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'dsh-valid-bash:escalation')
  assert.equal(sections[0].order, 201)
})

test('dsh 0.2.2 起装配对象没有 tools: 不抛错, 原样返回', async () => {
  const { ctx, assemble } = createCtx()
  apply(ctx)
  const presentation = { sections: [], contexts: [], variables: {} }
  assert.equal(await assemble(presentation), presentation)
})

test('dsh 0.2.1 的装配对象仍带 tools: 改下发的副本', async () => {
  const { ctx, assemble } = createCtx()
  apply(ctx)
  const original = bashParameters()
  const presentation = { tools: [{ name: 'bash', parameters: original }] }
  const assembled = await assemble(presentation)
  assert.notEqual(assembled, presentation)
  assert.notEqual(assembled.tools[0].parameters, original)
  assert.equal(assembled.tools[0].parameters.properties.sandbox_permissions.description, RELAXED)
  // 原副本保持不变.
  assert.equal(original.properties.sandbox_permissions.description, OFFICIAL)
})

test('agent/created 时改 agent 平面的活定义 (0.2.2 首轮就能看到)', () => {
  const { ctx, emit, setAgentTool } = createCtx()
  apply(ctx)
  const agent = { sessionId: 'agent-plane' }
  const definition = { parameters: bashParameters() }
  setAgentTool(agent, 'bash', definition)
  emit('agent/created', { agent })
  assert.equal(definition.parameters.properties.sandbox_permissions.description, RELAXED)
})

test('assemble 时顺手记下 context.scope 并补活定义', async () => {
  const { ctx, assemble, setAgentTool } = createCtx()
  apply(ctx)
  const scope = { scopeId: 'agent-plane' }
  const definition = { parameters: bashParameters() }
  setAgentTool(scope, 'pwsh', definition)
  await assemble({ sections: [], contexts: [], variables: {} }, { scope })
  assert.equal(definition.parameters.properties.sandbox_permissions.description, RELAXED)
})

test('重新注册后 tools/change 会再补一次 agent 平面的活定义', () => {
  const { ctx, emit, setAgentTool } = createCtx()
  apply(ctx)
  const agent = { sessionId: 'agent-plane' }
  setAgentTool(agent, 'bash', { parameters: bashParameters() })
  emit('agent/created', { agent })
  // bash 因 jobs 就绪重新注册, 得到新定义对象.
  const reRegistered = { parameters: bashParameters() }
  setAgentTool(agent, 'bash', reRegistered)
  emit('tools/change')
  assert.equal(reRegistered.parameters.properties.sandbox_permissions.description, RELAXED)
})
