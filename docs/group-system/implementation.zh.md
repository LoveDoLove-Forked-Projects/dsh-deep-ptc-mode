# Group System 开发分支验证

2026-12-17 UTC · Windows · Node.js 24.22.3 · DSH 0.3.0-rc.3 · 基于 Deep PTC 2.9.8 `f58683d`

本次实现位于 `feature/checkpoints-card-isolation`。工作区的正式版本号保持不变。[团队使用说明](../deep-group-team.zh.md#group-system) 介绍日常入口。[设计稿](README.md) 和[契约草案](contracts.zh.md) 保留了目标与取舍。

本地普通版预览包为 `dsh-deep-ptc-mode-2.9.9-group-system.2.tgz`，仅在临时打包副本中调整版本。SHA-256 为 `7e5cba66ab1ebca1dbc08700d5c6f8ecf75c3e14db5c14dfc7752797ff8aa11f`。解包核对了 248 个非清单文件，均与工作区逐字节一致。宿主演练使用该包的解包目录，临时注入离线测试替身。测试替身、测试凭据和浏览器脚本均未打入安装包。

## 对话中的授权卡

Leader 提交待授权计划或发起单次求助时，主对话与成员对话在输入框上方自动显示同一请求。卡片根据已有团队状态展示，不额外派发模型消息，也不创建会阻塞自身审批的第二张任务卡。用户可以直接批准、拒绝或稍后处理。拒绝只操作待授权版本，已授权计划需明确撤销。

本次在 RC3 浏览器中先打开对话，再让脚本成员提交计划。主对话收起第一版，切到 Codex 对话展开并拒绝，确认没有派工。模拟用户要求重新提交后，第二版自动弹出。在 375 像素宽的主对话中直接授权，之后才打开团队进度页检查结果。随后通过重启、额度恢复、撤销与换任演练。

本次复跑 704 项主包测试和 14 项终端测试，全部通过。Group System 专项已由 45 项增至 49 项，新增覆盖跨标签收起、会话及版本隔离、多入口提交锁、两个客户端同时作相反决定和单次求助。下方的 21 项 Windows 实机测试为上一预览包的验证记录。

## 实际运行方式

1. 由用户指定一位内置负责人，确认主任务。负责人通过 `overview` 了解工作、资源和个人安排，先建立工作项，再用 `plan.preview` 与 `plan.commit` 提交。用户可以在「团队进度」基于现有分工生成计划。
2. 用户核对将启动的成员、触发条件、备用复核人、次数和额度策略。首次授权前不会运行。有效授权内的更名、排序和收紧次数可以保留权限。改变条件、成员或扩大权限需要重新确认。
3. 成员按真实阶段更新看板。只有符合条件、尚未消耗且权限有效的安排才会启动新回合。用户手动休眠、暂停、待答卡、未确认任务、缺失的持久化确认均不能被计划覆盖。
4. 主动请求协作交给负责人处理。用户和负责人可检查个人规则，负责人能够说明原因后调整或锁定。成员只能安排自己。默认总上限 12，每人 6，单项个人恢复 1，未知额度下默认每条计划规则一次。账户窗口、启动计数与主任务轮次分别核对。
5. 旧交付被替换时检查下游实际使用的交付 ID，过期依据必须重新关联并验收。已确认未发的临时失败最多尝试三次，延迟分别为一秒和两秒。结果未知时保留待核对记录，不能自动重发。

## 代码入口

| 职责 | 主要实现 |
| --- | --- |
| 身份、原子写入与事件重放 | [团队服务](../../lib/team/team-service.mjs)、[状态折叠](../../lib/team/team-state.mjs)、[控制命令](../../lib/group-system/commands.mjs) |
| 条件、计划版本、授权范围与依赖校验 | [条件](../../lib/group-system/rules.mjs)、[计划](../../lib/group-system/plans.mjs) |
| 就绪判定、去重、返工上限、定时与恢复 | [调度计算](../../lib/group-system/schedule.mjs)、[派发执行](../../lib/group-system/dispatcher.mjs) |
| 额度与受限窗口 | [额度监测](../../lib/group-system/quota.mjs)、[现有容量换算](../../lib/team/capacity.mjs) |
| 逐人回执、卡片引用和定向消息 | [团队卡](../../lib/group-system/cards.mjs)、[工作包](../../lib/group-system/inputs.mjs) |
| DSH 回合与托管 CLI | [宿主适配器](../../lib/group-system/host.mjs)、[成员管理器](../../lib/group/group-manager.mjs)、[任务续跑入口](../../lib/tasks/task-context.mjs) |
| 网页、桌面、工具说明 | [调度面板](../../src/client/group-system.js)、[团队进度](../../src/client/team-view.js)、[按需指引](../../lib/group-system/guide.mjs) |

## 首版验证结果（group-system.1）

- 主包 721 项通过。700 项在沙箱内运行，另外 21 项使用同一版本的 Node.js 单独运行，覆盖 Windows 目录联接与实际 WPF 弹窗。终端包 14 项通过，清单检查通过。
- 主包中有 45 项 Group System 专项测试。包含 [720 种事件顺序](../../test/group-system-events.test.mjs)、[写入与回执故障](../../test/group-system-failures.test.mjs)、[卡片](../../test/group-system-cards.test.mjs)、[界面](../../test/group-system-ui.test.mjs) 和[计划权限](../../test/group-system.test.mjs)。原先的 22 项简化设计演练另行通过，不计入主包数。
- [原有团队端到端演练](../../scripts/check-team-e2e.mjs) 21 项通过。覆盖独立客户端配对、凭据撤销、临时 Git 仓库、工作树、分支前移、交付冻结、试合并和宿主重启。34 条看板记录对应零个额外模型回合。
- [Group System 宿主演练](../../scripts/check-group-system.mjs) 使用真实 RC3 Web 宿主、真实会话日志、权限检查、认证桥接、独立命令行进程和 Chrome。四个内置角色轮流带队。先由 Codex 开发、Claude 复核、DSH 接手，再重启宿主核对无重发。切换 DSH 带队后模拟零额度，恢复后只收到指定工作。随后 Claude 与 Antigravity 分别带队，核对定向卡、逐人签收和复核。1360 与 375 像素界面均通过。
- RC3 预设对照覆盖常规、第三方工具、异常插件、安全回退、运行时更新、技能、创造模式、工具覆盖、交互卡片和项目引导 10 个离线场景。构建一致性、热更新、接口快照和 10 种预设环境检查通过。
- 额外验证了撤销计划后暂停、恢复同一主任务，不会唤回通用自动续跑。写入已更新内存、随后持久化抛错时，原执行单即时转为待核对。交互卡按钮通过一次性调用标识核对原点击，保留其他等待卡、用户暂停和宿主权限检查。

### 前后对照

[离线探针](probe.mjs) 调用真实服务和模拟运行器。每个步骤都从同一初始状态开始。旧版的原始观察见[基线记录](validation.zh.md)。

| 检查 | 2.9.8 基线 | 当前开发分支 |
| --- | --- | --- |
| 100 次无关进度更新后采集的不同 DSH 团队摘要，含初值 | 101 | 1 |
| 两次无关 Claude 回合携带该进度 | 两次 | 零次 |
| DSH 工具读取 overview 后的请求状态 | received | saved |
| 三人广播只有一人完成，另一人的收件箱 | 消失 | 仍可见 |
| 上述广播产生的允许唤醒通知 | 1 | 0 |

## 复验入口

在仓库根目录执行。宿主脚本使用单独安装的 RC3，`PTC_RUNTIME_MODULES` 指向其 `node_modules`。浏览器演练另设 `GS_BROWSER_MODULE` 指向 Playwright Core 的入口文件，`GS_CHROME` 指向测试浏览器。可选 `GS_PACKAGE_ROOT` 指向预览包的解包目录。真实 Windows 弹窗测试需显式设置 `DPT_POPUP_SMOKE=1`，默认跳过。

```powershell
npm.cmd run check
node --test test/group-system*.test.mjs
node docs/group-system/probe.mjs
npm.cmd run check:group-system
npm.cmd run check:team-e2e
npm.cmd run test:tui
```

## 已知边界

- 宿主测试中的 CLI 决策由脚本模拟，DSH 使用离线模型适配器。测试未登录商业账户，没有真实供应商消耗、计费或长期运行收益数据。宿主标题生成等辅助调用按用途单独识别。
- 自动计划只覆盖内置角色和可运行的主会话。外部客户端仍使用手动看板。跨供应商不折算额度，也不能保证第三方账户为任务保留余额。Antigravity 缺乏可核验的原生额度时使用未知额度策略或手填估计。
- 备用自动接手限于已指定的独立复核人。涉及写入工作的改派必须先核对在途执行、依赖和未结子代理。复杂条件由 Leader 通过工具编排，界面提供规则列表与基于工作项的快捷生成。
- 外部执行器和会话日志之间不能保证完全原子提交。执行状态不明时，用户应核实原进程、交付物和实际副作用后再决定是否允许重试。
