import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(join(root, 'lib/client.js'), 'utf8')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

const documentMock = {
  getElementById: () => null,
  createElement: () => ({ id: '', textContent: '', style: {}, remove() {} }),
  head: { appendChild() {} },
}

function loadPlugin({ document = documentMock, window = {} } = {}) {
  /** @type {Array<{ id: string, factory: Function }>} */
  const registrations = []
  vm.runInNewContext(source, {
    Promise,
    queueMicrotask,
    MutationObserver: class { observe() {} disconnect() {} },
    document,
    window: {
      ...window,
      __ModuleLoader__: {
        load(registration) {
          registrations.push(registration)
        },
      },
    },
  })
  assert.equal(registrations.length, 1)
  return registrations[0]
}

/** 插件在独立 vm realm 里执行, 深比较前先摊平成当前 realm 的普通对象. */
const plain = (value) => JSON.parse(JSON.stringify(value))

/** 取插件的纯逻辑出口 (只提供 react, 其余平台模块视作缺失). */
function loadInternals() {
  const reactCalls = []
  return loadPlugin().factory((id) => {
    if (id === 'react') return reactMock(reactCalls)
    throw new Error(id)
  }).__internals
}

const reactMock = (reactCalls) => ({
  createElement: (type, props, ...children) => {
    const element = { type, props, children }
    reactCalls.push(element)
    return element
  },
  Fragment: 'Fragment',
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useRef: () => ({ current: null }),
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
})

const primitivesMock = {
  TerminalBlock: () => null,
  Tooltip: () => null,
  TextShimmer: () => null,
  IconApiOutlineRegular: () => null,
  IconChevronDownOutlineRegular: () => null,
  IconChevronUpOutlineRegular: () => null,
  IconInspectOutlineRegular: () => null,
  writeClipboard: () => Promise.resolve(true),
}

/**
 * 挂载插件.
 * @param withPrimitives - 是否提供官方 primitives (决定走自绘卡片还是纯转发).
 * @param originals - 官方已注册的同 key 条目.
 */
function mount(plugin, { withPrimitives = true, originals = [] } = {}) {
  const reactCalls = []
  const modules = {
    react: reactMock(reactCalls),
    'react-dom': { flushSync: (fn) => fn() },
    'react-dom/client': { createRoot: () => ({ render() {}, unmount() {} }) },
    '@deepseek-ai/dsh-client-ui-primitives': primitivesMock,
  }
  const pluginExports = plugin.factory((id) => {
    const module = modules[id]
    if (module === undefined || (withPrimitives === false && id !== 'react')) {
      throw new Error(`unexpected require: ${id}`)
    }
    return module
  })

  const slotRegs = []
  const ctx = {
    document: documentMock,
    effect: (callback) => {
      const dispose = callback()
      if (typeof dispose === 'function') dispose()
    },
    slots: {
      inject(name, callback) {
        assert.equal(name, 'tool.call.toolview')
        const result = callback()
        if (result !== undefined && typeof result[Symbol.iterator] === 'function') {
          for (const item of result) void item
        }
      },
      register(options, component) {
        slotRegs.push({ options, component })
        return () => {}
      },
      entries(name) {
        assert.equal(name, 'tool.call.toolview')
        return originals
      },
    },
  }

  pluginExports.apply(ctx)
  return { pluginExports, slotRegs, reactCalls }
}

const originalRow = (key) => ({
  options: { key, priority: 0 },
  component: (props) => props,
})

test('client bundle registers the package id and slots inject', () => {
  const plugin = loadPlugin()
  assert.equal(plugin.id, 'dsh-valid-bash')
  const { pluginExports, slotRegs } = mount(plugin)
  assert.deepEqual([...pluginExports.inject], ['slots'])
  assert.deepEqual(
    slotRegs.map((entry) => [entry.options.key, entry.options.priority, entry.options.locale]),
    [
      ['bash', -1, 'conversation'],
      ['pwsh', -1, 'conversation'],
    ],
  )
  assert.deepEqual(
    slotRegs.map((entry) => entry.component.name),
    [
      'ValidBashShellRow',
      'ValidBashShellRow',
    ],
  )
})

test('no rows are registered when platform primitives are missing', () => {
  const plugin = loadPlugin()
  const { slotRegs } = mount(plugin, { withPrimitives: false, originals: [originalRow('bash')] })
  assert.equal(slotRegs.length, 0)
})

const shellProps = (overrides) => ({
  toolName: 'bash',
  phase: 'start',
  sessionId: 's1',
  ...overrides,
})

test('shell row forwards to the official component inside its own container', () => {
  const plugin = loadPlugin()
  const original = originalRow('bash')
  const { slotRegs, reactCalls } = mount(plugin, { originals: [original] })
  const bash = slotRegs.find((entry) => entry.options.key === 'bash')
  const rendered = bash.component(shellProps({
    block: {
      callId: 'c1',
      name: 'bash',
      argsRaw: JSON.stringify({ command: 'node -v', description: 'check node' }),
    },
  }))
  assert.equal(rendered.type, 'div')
  assert.deepEqual(rendered.props.className, 'dvb-shell')
  assert.equal(reactCalls[0].type, original.component)
})

test('shell row forwards the block unchanged, including background calls', () => {
  const plugin = loadPlugin()
  const original = originalRow('bash')
  const { slotRegs, reactCalls } = mount(plugin, { originals: [original] })
  const bash = slotRegs.find((entry) => entry.options.key === 'bash')
  const block = {
    callId: 'c1',
    name: 'bash',
    argsRaw: JSON.stringify({ command: 'node job.js', description: 'background', run_in_background: true }),
  }
  bash.component(shellProps({ block }))
  const forwarded = reactCalls[0]
  assert.equal(forwarded.type, original.component)
  assert.equal(forwarded.props.block, block)
})

test('shell row still forwards while preparing or on malformed args', () => {
  const plugin = loadPlugin()
  const original = originalRow('bash')
  const { slotRegs, reactCalls } = mount(plugin, { originals: [original] })
  const bash = slotRegs.find((entry) => entry.options.key === 'bash')

  bash.component(shellProps({ phase: 'preparing', block: { callId: 'c1', argsRaw: '{"command":"node -v"}' } }))
  bash.component(shellProps({
    block: { callId: 'c2', name: 'bash', argsRaw: JSON.stringify({ command: '' }) },
  }))
  assert.equal(reactCalls[0].type, original.component)
  assert.equal(reactCalls[2].type, original.component)
})

test('pwsh row reuses the official bash row when pwsh has no original', () => {
  const plugin = loadPlugin()
  const original = originalRow('bash')
  const { slotRegs, reactCalls } = mount(plugin, { originals: [original] })
  const pwsh = slotRegs.find((entry) => entry.options.key === 'pwsh')
  pwsh.component(shellProps({
    toolName: 'pwsh',
    phase: 'preparing',
    block: { callId: 'c1', argsRaw: '{"command":"Get-Location"}' },
  }))
  assert.equal(reactCalls[0].type, original.component)
})

test('wrapper returns null when the original row is missing', () => {
  const plugin = loadPlugin()
  const { slotRegs, reactCalls } = mount(plugin, { originals: [] })
  const bash = slotRegs.find((entry) => entry.options.key === 'bash')
  assert.equal(bash.component(shellProps({ block: { callId: 'c1', argsRaw: '{}' } })), null)
  assert.equal(reactCalls.length, 0)
})

test('PLUGIN_VERSION stays in sync with the package version', () => {
  assert.equal(loadInternals().PLUGIN_VERSION, `v${pkg.version}`)
  assert.match(source, new RegExp(`const PLUGIN_VERSION = 'v${pkg.version.replace(/\./g, '\\.')}'`))
})

test('parseShellCall separates the command from the other args shown in the hover bubble', () => {
  const __internals = loadInternals()
  const call = __internals.parseShellCall({
    command: 'node script.js\nnode other.js',
    description: 'run scripts',
    workdir: 'packages/a',
    timeoutMs: 5000,
    run_in_background: true,
    sandbox_permissions: 'danger-full-access',
    justification: 'needs write access',
  })
  assert.equal(call.command, 'node script.js\nnode other.js')
  assert.equal(call.description, 'run scripts')
  assert.equal(call.workdir, 'packages/a')
  assert.equal(call.background, true)
  assert.deepEqual(plain(call.extra), {
    description: 'run scripts',
    workdir: 'packages/a',
    timeoutMs: 5000,
    run_in_background: true,
    sandbox_permissions: 'danger-full-access',
    justification: 'needs write access',
  })

  assert.equal(__internals.parseShellCall({ command: '   ' }), null)
  assert.equal(__internals.parseShellCall({ command: 'ls', run_in_background: 'yes' }), null)
  assert.equal(__internals.parseShellCall({ command: 'ls', timeoutMs: 0 }), null)
  assert.equal(__internals.parseShellCall({ command: 'ls', workdir: 7 }), null)
})

test('probeLabels covers every label the official terminal block calls', () => {
  const __internals = loadInternals()
  const labels = __internals.probeLabels()
  assert.equal(typeof labels.commandLine, 'function')
  assert.equal(labels.commandLine(2), 'command line 2')
  for (const key of ['signal', 'exitCode', 'expandAria', 'expand']) {
    assert.equal(typeof labels[key], 'function')
  }
  for (const key of ['noExitCode', 'running', 'failed', 'done', 'copy', 'copied', 'noOutput', 'collapseAria', 'collapse']) {
    assert.equal(typeof labels[key], 'string')
  }
})

test('React 延迟提交时探针不会提前缓存结构变更, 提交后仍能识别缺失的终端块', async () => {
  let rendered
  let inspections = 0
  let unmounts = 0
  let removed = false
  const container = {
    style: {},
    appendChild() {},
    setAttribute() {},
    querySelector() { inspections++; return null },
    remove() { removed = true },
  }
  const plugin = loadPlugin({
    document: { body: { appendChild() {} }, createElement: () => container },
    window: { setTimeout, clearTimeout },
  })
  const modules = {
    react: reactMock([]),
    'react-dom/client': { createRoot: () => ({
      render(element) { rendered = element },
      unmount() { unmounts++ },
    }) },
    '@deepseek-ai/dsh-client-ui-primitives': primitivesMock,
  }
  const { runStructureProbe } = plugin.factory(id => modules[id]).__internals
  const pending = runStructureProbe()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(inspections, 0)
  assert.equal(runStructureProbe(), pending)
  rendered.props.ref(container)
  assert.equal(unmounts, 0)
  assert.deepEqual(plain(await pending), { status: 'mismatch', detail: 'block' })
  assert.equal(unmounts, 1)
  assert.equal(removed, true)
})

test('悬停首行提示符时显示参数, 不依赖目录名', () => {
  const { attachTerminal } = loadInternals()
  const handlers = new Map()
  const prompt = {
    textContent: '~',
    addEventListener: (name, fn) => handlers.set(name, fn),
    removeEventListener: name => handlers.delete(name),
    getBoundingClientRect: () => ({ left: 4, bottom: 24 }),
  }
  let tip
  const dispose = attachTerminal({
    append: node => { tip = node },
    querySelector: selector => selector === '[data-terminal-banner] [data-terminal-prompt]' ? prompt : null,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  }, { argsLabel: '{}' })
  handlers.get('mouseenter')({ currentTarget: prompt })
  assert.equal(tip.hidden, false)
  handlers.get('mouseleave')()
  assert.equal(tip.hidden, true)
  dispose()
  assert.equal(handlers.size, 0)
})

test('probeNotice names the plugin version and distinguishes a broken probe', () => {
  const __internals = loadInternals()
  assert.equal(__internals.probeNotice('ok'), undefined)
  assert.equal(__internals.probeNotice('pending'), undefined)
  assert.match(__internals.probeNotice('changed'), /请检查插件更新 \(v\d+\.\d+\.\d+\)$/)
  assert.match(__internals.probeNotice('mismatch'), /请检查插件更新 \(v\d+\.\d+\.\d+\)$/)
  assert.match(__internals.probeNotice('failed'), /无法校验官方卡片实现/)
})
