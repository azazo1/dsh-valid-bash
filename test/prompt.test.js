import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { SessionDataService } from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as bash from '@deepseek-ai/dsh-tool-bash'
import * as pwsh from '@deepseek-ai/dsh-tool-pwsh'
import * as native from '@deepseek-ai/dsh-tool-registry-native'
import Tools from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { ESCALATION_SECTION_TEXT } from '../lib/inject-prompt.js'
import * as plugin from '../lib/index.js'

test('官方工具经 ToolStep 捕获和提示组装后仍有新指引, 卸载时完整还原', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const agent = { id: 'prompt' }
  ctx.provide('agents', { list: () => [agent] })
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('shellEnv', {})
  ctx.provide('workingDirectory', {})
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write' }) })
  for (const entry of [SessionDataService, SessionProjectionRegistry, SystemPrompt, Tools, native, bash, pwsh]) {
    await ctx.plugin(entry)
  }
  const assemble = () => ctx.systemPrompt.assemble({ scope: agent, toolStep: ToolStep.capture(ctx.tools, agent) })
  const before = await assemble()
  const fiber = ctx.plugin(plugin)
  await fiber
  const active = await assemble()
  for (const name of ['bash', 'pwsh']) {
    const field = assembly => assembly.tools.find(tool => tool.name === name).parameters.properties.sandbox_permissions
    const { description: original, ...constraints } = field(before)
    const { description: replaced, ...remaining } = field(active)
    assert.ok(replaced && replaced !== original, name)
    assert.deepEqual(remaining, constraints)
  }
  assert.equal(renderPrompt(active).split(ESCALATION_SECTION_TEXT).length, 2)
  await fiber.dispose()
  const after = await assemble()
  assert.deepEqual(after.tools, before.tools)
  assert.equal(renderPrompt(after), renderPrompt(before))
})
