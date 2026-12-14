# dsh-valid-bash

放宽 DSH 沙箱提权参数校验的插件, 作用于 bash, pwsh, write, edit 和 apply_patch 工具. 同时给 Web 对话里的 bash / pwsh 卡片补上参数 hover 浮层与复制按钮的 Shift 行为.

## 解决的问题

DSH 0.3.0-rc.1 已将同模式或更窄的有效请求按当前权限执行. bash 和文件工具还会忽略同模式请求中缺失或空白的 `justification`. pwsh 仍会先校验参数配对和说明, 真正扩大权限的请求也仍需提供非空说明. 插件统一处理这些差异, 保留 DSH 的审批流程.

Web 卡片在 0.2.0 还有第三层问题: `ui-tool` 的 `validEscalationFields` 用同样的规则判断能否展开. 模型只要带上空 `justification` 或无效的 `sandbox_permissions`, 命令即使已经跑完, 卡片也会保持折叠. 0.2.1 已经删除这个判定, 这部分不再需要插件处理.

官方卡片在 0.2.1 还补齐了长命令横向滚动与后台调用的命令展示. 插件现在只保留官方没有的两个交互: 参数浮层与 Shift 复制命令.

## 特性

- 在 `tools/execute` 阶段统一处理 bash, pwsh, write, edit 和 apply_patch 工具的提权参数.
- 同模式提权请求 (如请求 `workspace-write` 而当前已是 `workspace-write`) 剥离提权参数, 直接以当前模式执行, 不再报错.
- 空 `justification` 不再被拒: 合法升级场景自动补默认说明, 无需升级场景直接剥离参数.
- 合法升级审批不被绕过: 例如 `read-only` 请求 `workspace-write` 仍走正常用户审批流程.
- 沙箱模式无法解析时剥离提权参数, 保证调用继续执行.
- 放宽模型看到的 bash / pwsh 提权说明: 官方文案只承认"被沙箱拒绝之后的一次性重试", 插件改为已知需要更宽权限时第一次也可以直接带 `sandbox_permissions`, 并补一段独立段落说明, 不必先花一轮做注定失败的试探.

### bash / pwsh 卡片

卡片本身完全由官方组件渲染, 插件只在它上面接两件事:

- 悬停第一行的提示符小块: 浮出这次调用除 `command` 之外的参数 (JSON), 方便核对 `workdir` / `timeoutMs` / `run_in_background` 等.
- 复制按钮仍是官方那颗 (位置与观感都不变): 点击由官方复制输出, 按住 Shift 点击改复制完整命令.

长命令横向滚动, 后台调用的命令展示与卡片展开都由官方 0.2.1 提供. 插件不再改写渲染用的 block, 也不接管展开行为. 命令文本的完整查看交给官方滚动和选中, 不再额外做命令浮层. write / edit 卡片保持官方实现, 插件不注册它们.

### 上游变更提示

Host 只替换 bash 和 pwsh 的 `sandbox_permissions` 参数说明. 上游说明变化或字段不可写时保留原值, 每种工具只告警一次. 独立的系统提示段不依赖参数文案. 文件工具沿用宿主原文.

首次挂载卡片时, 插件会离屏渲染一个带输出的官方终端块. 等 React 提交后, 插件在模拟的行容器内检查提示符, 复制按钮和输出区, 并尝试挂载参数浮层和变更提示. 同一页面的所有卡片共用这次检查结果.

如果结构不匹配或检查失败, 卡片行末会显示带插件版本的灰字提示. 悬停可查看具体原因, 例如 `mismatch/officialCopy` 表示找不到复制按钮, `failed/timeout` 表示 5 秒内未收到 React 提交回调. 提示只影响显示, 不改变卡片行为.

如果宿主的平台模块表里没有 `react-dom/client` 或 `@deepseek-ai/dsh-client-ui-primitives`, 插件不注册任何卡片, 官方卡片原样工作.

## 安装

Web 端装进 `web` profile:

```shell
dsh plugin --profile web add azazo1/dsh-valid-bash
```

装完重启 `dsh web`, 浏览器里刷新一次页面.

桌面端装进 `desktop` profile. 它由 Electron 应用独占管理, `dsh plugin` 会拒绝 `--profile desktop`, 所以要用应用内的插件管理器: 在插件页的安装入口填上面命令里对应的包名或本地目录. 装上后重启应用, 窗口刷新一次.

支持的 DSH 版本范围为 `^0.3.0-rc.1`.

web 与 desktop 两个 profile 跑的是同一套 Web 应用, 桌面端只是多起一个 Host 子进程并给 `<html>` 打上平台标记, 所以同一份包在两边通用, 不需要分别构建.

## 使用

插件挂载后自动生效, 无需额外配置.

## License

MIT
