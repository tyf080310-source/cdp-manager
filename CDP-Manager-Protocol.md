# 工具、授权与故障处理

## 三种能力范围

| 范围 | 实际名称和数量 |
|---|---|
| Chrome Live CDP 1.3.0 源码 | `tools.mjs` 声明 36 个工具。`makeService` 的旧接口和单连接锁保留 |
| 管理模式源码 | `manager/protocol.mjs` 逐项允许这 36 个名字，并增加下面 6 个。控制台的授权、撤销和核对没有开放为 MCP 工具 |
| 单人 MCP | 默认 `node plugins/chrome-live-cdp/server/main.mjs`，`initialize` 报 1.3.0，`tools/list` 返回 36 个 |
| 管理 MCP | `node managed-mcp.mjs` 或原入口加 `--managed`，公布 `chrome-live-cdp-manager` 1.3.0-manager.1，`tools/list` 返回 42 个 |
| 开发时的当前对话 | 实际可调用 9 个。`status`、`self_test`、`tabs`、`snapshot`、`click`、`fill`、`open_background`、`close_owned`、`disconnect`。这与现场 1.0.0 缓存启动后发现的列表一致。对话里的 `status` 只返回 Chrome 版本及连接概况，不能据此独立确认插件版本 |

当前插件目录和对话没有因这次交付而改变。独立 MCP 测试证明服务能公布工具，实际宿主还可能过滤工具。不能把服务器的清单当作当前聊天已经能调用的清单。

## 管理模式新增工具

| 工具 | 用途和参数 |
|---|---|
| `manager_targets` | 枚举已获准的目标。可传 `host`、`origin`、`alias` 过滤。返回本次连接的 `browser`、稳定的 `tab`、精确 `origin`、别名和可用时的窗口号 |
| `lease_check` | 用 `browser, origin, mode` 加 `tab` 或 `alias` 检查冲突。未指定目标时必须只有一个匹配。检查不保留权利 |
| `lease_acquire` | 同上，`mode` 为 `read` 或 `write`。可选 `ttlMs` 取 500 到 600000，默认 60000。返回 `lease, generation, browser, tab, origin, document, mode, remainingMs, lock` |
| `lease_list` | 查看授权范围内的使用者、模式、作用范围、剩余时间和最后回执。看不到他人的租约句柄 |
| `lease_renew` | 传 `lease, generation` 和可选 `ttlMs`。在同一标签页队列中重新检查授权、超时、文档和终端。失效后不能续活 |
| `lease_release` | 传 `lease, generation`。重复释放已结束的近期租约返回 `alreadyReleased`。更早的未知句柄会被拒绝，不影响新租约 |

## 原有 36 个名字

| 类别 | 名称 | 管理模式限制 |
|---|---|---|
| 连接和发现 | `status`、`tabs`、`disconnect` | `status` 不发起 Chrome 连接，只登记管道会话。`tabs` 过滤授权范围。断开仅清理本连接 |
| 只读 | `snapshot`、`find_controls`、`screenshot`、`wait_for`、`terminal_text`、`terminal_read`、`terminal_wait` | 查看或写入租约。截图不用焦点模拟，隐藏页优先文本。等待在轮询间让出标签页 |
| 范围限制 | `lock_target`、`unlock_target` | 限制本租约范围，不会取得写入权。传终端输入框 `ref` 收窄到活动终端。解锁同时释放租约 |
| 键盘、终端和表单 | `terminal_send`、`terminal_key`、`type_text`、`press`、`fill`、`select`、`click` | 独占写租约，目标在后台。终端动作必须有终端锁。`submit` 必须显式给出布尔值 |
| 指针和滚动 | `hover`、`mouse_click`、`double_click`、`right_click`、`drag`、`scroll`、`reveal` | 全部按写入处理，包括移入、滚动到控件以及悬停 |
| 导航和关闭 | `navigate`、`reload`、`back`、`forward`、`close_owned` | 独占写租约和新鲜快照。导航限制同来源。关闭还需本会话实际创建，切换代次不能继承关闭权到其他连接 |
| 文件 | `upload_file`、`jupyter_upload` | 独占写租约加控制台一次性批准。保留路径、类型、可见文件输入控件或 Jupyter 文件列表校验 |
| 创建 | `open_background`、`open_link_background`、`self_test` | 仅限来源级写授权和对应的一次性许可。链接打开还需来源页写租约与快照。其他两个须先释放现有租约。已存在的精确页面优先复用 |

终端锁只允许目标快照与终端专用动作，不能用普通点击、键盘、导航、上传、关闭或新开页面绕开。其他客户端对同一标签页只有读权。其他标签页的合法操作独立执行。未知工具、额外参数和没有明确列入协议的 CDP 动作均拒绝。

## 双客户端调用示例

先让甲、乙分别调用 `status({})`，在管理控制台按两个连接编号授予“视频终端”写入和查看权限。以下为 MCP 客户端伪代码，`call` 代表各自的 `tools/call`。示例只展示输入一行未提交的演示文字，不会运行视频命令。实际使用前必须核实空闲提示符和已有输入。

```js
// 甲
const list = await A.call("manager_targets", {alias: "视频终端"})
if (list.total !== 1) throw Error("目标不唯一")
const {browser, tab, origin} = list.pages[0]
const target = {browser, tab, origin, alias: "视频终端"}
const conflict = await A.call("lease_check", {...target, mode: "write"})
if (!conflict.available) throw Error("先核对占用和回执")
const w = await A.call("lease_acquire", {...target, mode: "write", ttlMs: 120000})
const aw = {tab, origin, lease: w.lease, generation: w.generation}
if (w.lock !== "terminal") throw Error("此例要求绑定终端的别名")
const before = await A.call("snapshot", aw)
const terminal = before.controls.find(x => x.terminal)
if (!terminal || terminal.activeTabs[0] !== "终端 1") throw Error("终端变更")
const prompt = await A.call("terminal_text",
  {...aw, ref: terminal.ref, snapshotId: before.snapshotId, lines: 4})
// 人工核实 prompt、空闲状态、目标和授权后，再取一次新快照
const fresh = await A.call("snapshot", aw)
const t = fresh.controls.find(x => x.terminal && x.activeTabs[0] === "终端 1")
if (!t) throw Error("停止输入")
await A.call("terminal_send", {...aw, ref: t.ref, snapshotId: fresh.snapshotId,
  text: "仅作演示", submit: false})
// 甲应再取新快照并用 terminal_text 读回，回执不明时不重复发送
```

```js
// 乙通过自己的连接查目标，不复制甲的句柄或控件引用
const found = await B.call("manager_targets", {alias: "视频终端"})
if (found.total !== 1) throw Error("目标不唯一")
const p = found.pages[0]
const r = await B.call("lease_acquire", {browser: p.browser, tab: p.tab,
  origin: p.origin, alias: "视频终端", mode: "read"})
const br = {tab: r.tab, origin: r.origin, lease: r.lease, generation: r.generation}
const snap = await B.call("snapshot", br)
const view = snap.controls.find(x => x.terminal && x.activeTabs[0] === "终端 1")
if (!view) throw Error("停止查看")
const progress = await B.call("terminal_text",
  {...br, ref: view.ref, snapshotId: snap.snapshotId, lines: 8})
await B.call("lease_release", {lease: r.lease, generation: r.generation})
// 甲核对结果后在自己的会话释放
await A.call("lease_release", {lease: w.lease, generation: w.generation})
```

使用普通页面别名时，先申请页面租约并取快照。核对活动终端后用 `lock_target` 传入相同的 `tab, origin, lease, generation, snapshotId, ref`。收窄后重新取快照。不可将原版只含数字的 `ref` 跨快照使用。

## 如何防止抢占

1. 同一 Windows 用户使用固定服务名。管道创建时显式设置当前 SID 的 DACL、拒绝远程客户，并使用首实例标志。启动时回读访问规则。Windows 的默认管道权限不足以表达这个边界，详见 [管道访问控制](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights) 和 [CreateNamedPipeW](https://learn.microsoft.com/zh-cn/windows/win32/api/namedpipeapi/nf-namedpipeapi-createnamedpipew)。
2. 私有目录中短期握手密钥用于管道双方相互核验。服务从系统取得客户端 PID，为每条已验证连接随机分配会话编号。用户通过独立控制台把权限授给这条连接。MCP 自报名称、别名、进程号、旧租约，单独或组合都不能替代该连接的授权。同一账户中能任意运行本机程序的进程不属于此隔离边界。
3. 执行器按标签页排队，申请、校验、发出 CDP 动作和接收结果包含在同一串行区间。新建页面另有全局队列。过期、断线或撤销能在动作中途作废下一步。已经进入浏览器的事件不可撤销。等待类工具只在单次探测时进入队列。
4. 区分浏览器连接实例、标签页 ID、站点来源、主框架和加载器、文档创建时刻、终端节点及活动标签。隔离世界通过 WeakMap 识别被同名替换的节点，观察选中状态变化。终端来回切换、同地址路由事件、载入新文档、断开调试都会使旧租约失效。第一版允许因无法确认身份而保守拒绝。
5. 每份租约有随机句柄、递增代次、单调时钟及墙上时钟到期检查。管理模式必须显式携带租约和代次，不会把迟到命令自动套上新租约。快照编号最长 90 秒且一次使用。每个网页动作仍进行原来的目标和来源校验。
6. 首次可能修改页面之前，以排他方式写入并刷新本地未决记录。随后再检查租约和目标。协议返回且代理完成本地标准输出写入后，代理发回收到结果的确认。任何中途失联或不确定的部分执行均保留“待核对”，禁止继续向该目标发出写入。用户核对后才能解除，重启不会自动清空。协议确认无法保证客户端程序已读取字节，更无法保证网站完成业务操作。
7. 持久记录只含操作编号、目标 ID 的摘要、连接编号、动作名、时间。受管工具没有 Cookie 导出、调试命令透传或任意页面脚本执行。终端输出和截图仍可能包含隐私，只按任务范围查看。别名、许可、工具参数和快照不写进未决记录。

## 验证范围

`SelfCheck.cmd` 在独立测试目录运行，既不注册服务也不连接 Chrome。它会在模拟浏览器端执行真实的页面检查代码，使用真实 Windows 管道、独立 MCP 进程和实际进程终止。服务运行后输入 `验收`，会另建测试专用管道，以隔离测试租约和用户授权，并只借用控制台已经打开的 Chrome 调试连接。模拟终端不等同真实 Jupyter 后端。最终真机结果以相应机器的 `live.json` 为准，不能把离线通过、后台文字回退或按键回执当作真机画面与任务成功的证据。
