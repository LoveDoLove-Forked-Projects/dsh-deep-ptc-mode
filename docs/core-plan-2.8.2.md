# 2.8.2 核心实施方案（代码层）

配合 design-2.8.2.md 的决定。这里写模块边界和接口，实现以此为准。

## 1. 来源标记 `lib/interaction/sources.mjs`

- 有效用户互动：`source.kind === 'user'`（用户聊天）或 `'deep-ptc-card'`（用户在卡片上作答，命令已核对 via）。旧种类 `deep-ptc-brief`、`deep-ptc-brief-revision`、`deep-ptc-project` 只在折叠旧日志时认。
- `send(agent, { channel, text, summary }, { wake })`：Deep PTC 发给模型的唯一出口，`source = { kind: 'deep-ptc-system', channel, form: 'notice', summary }`，正文首行带 `[Deep PTC · <channel>]`。channel 取 task / toggle / continue / reminder / notice。
- `wake: false`（开关类）或当前有卡在等：放进 outbox，不唤醒模型。
- 卡片作答仍用 `kind: 'deep-ptc-card'`，正文首行 `[Card answer …]`，由 cards 域生成。

## 2. 统一交互账本 `lib/interaction/ledger-*.mjs`

- 事件 `plugin:dsh-deep-ptc-mode/cards`（沿用，旧卡照常折叠），记录 v3。投影键 `deepPtcCards`，stateVersion 升级。
- 版本字段：`{ id, rev, turn, anchor, posted, kind, waits, phase, result, ...body }`，kind 取值：
  - `card`：展示卡或互动卡，有按钮才等待；
  - `question`：提问卡，等待；
  - `task-ask`：任务提问卡，题目按 goal / detail / requirement 分组，等待；
  - `task-confirm`：任务确认卡，等待；
  - `task-adjust`：任务调整卡，等待；
  - `sleep-confirm`：深睡确认卡，等待；
  - `project-proposal`：项目卡提案，等待。
- `waits` 由 kind 和按钮决定（`waitsFor(body)`），不由模型指定。
- 命令 `deep-ptc-card-act`：沿用名字，结构不变，必须带 via。`handlers.register(kind, { answer, dismiss, unanswer })`：tasks、sleep、project 各自注册自己的种类；card 和 question 由 cards 域处理。
- `waiting(state)` / `awaitingUser(session)`：全插件唯一的「有没有卡在等」。

## 3. 步前闸门 `lib/interaction/gate.mjs`

- 监听 `agent/pre-step`（prepend），对象：Deep PTC 主会话，每一步都检查。
- 放行条件：本步消息含有效互动，或 `awaitingUser` 为假。否则挂起，直到收件箱出现有效互动、卡片被结算、中止或关闭。
- 放行时 `return { ...(await next()), messages }`：先放有效互动，再放其他消息（保持各自的到达顺序），最后放 outbox。挂起期间新进收件箱的消息用 `agent.inbox.claim('next-step', turn)` 领入本步。
- 任务未确认（待确认 / 曾被确认）不在这里挂起，由工具门禁拒绝改动类工具。模型发了确认卡之后，再由本闸门等待。

## 4. 未回答 `lib/interaction/unanswered.mjs`

- 用户聊天消息（`session/event` 的 human message）→ 把所有在等的卡结算为 unanswered，走命令（`via: 'message'`），由各种类的 handler 收尾。

## 5. 任务系统 `lib/tasks/`

- 复用 `task-brief.mjs` 的纯逻辑：条目、引用、覆盖、跳过、子句、压缩桩文本。
- `task-state.mjs`：事件 `plugin:dsh-deep-ptc-mode/task`，键 `deepPtcTask`。状态：
  `{ rev, items, messages, since, status: 'none'|'pending'|'confirmed'|'was-confirmed'|'done'|'dropped', versions: [{ v, items, at, via, change? }], rounds, cap, paused?, legacy? }`。
  - 折叠用户聊天消息：status 为 confirmed 时变成 was-confirmed；同时记录消息，供覆盖检查使用（沿用 brief 的消息折叠）。
  - 卡片作答只作为可引用的原话记录，不降级。
  - 旧 `plugin:dsh-deep-ptc-mode/brief` 记录折成 `legacy`（只读快照）。
- 工具 `task`（预设行 `dsh-deep-ptc-mode/task-tool`），各动作：
  - `ask`：发 task-ask 卡；
  - `file`：写条目草稿，带引用 / 推断，返回覆盖情况，不弹卡；
  - `propose`：发 task-confirm 卡，内容是草稿的全部条目，并排显示原话，status 变为 pending；
  - `keep`：曾被确认、而用户消息没有新要求时，发轻量确认卡；
  - `adjust`：发 task-adjust 卡，列出旧 / 新对比的行，可带 `blocked: true` 表示做不到、请求修改；
  - `progress`：标记条目完成并附证据，不弹卡；
  - `read`、`source`：读任务卡、翻阅原话；
  - `complete`：不带 verdicts 时返回最新任务卡的验收清单；带 verdicts 时逐项核对，全部通过才完成，并归档到项目记录卡；
  - `assign`（给子代理指派任务，子代理收到的任务卡直接是被确认状态）、`report`（子代理把用户直接对它说的话报给父代理）。
- 卡片的作答处理：
  - confirm → 写一个版本（v+1），status 变为 confirmed，rounds 清零；
  - revise → 带每条的备注退回给模型；
  - adjust apply → 新版本，status 变为 confirmed；
  - 关闭或 unanswered → 告知模型，状态不变。
- 状态部件 `deep-ptc:task`：最新任务卡的文本加状态行；变化由 context-modules 以追加差异的形式进入上下文。
- 门禁：status 为 pending 或 was-confirmed 时，拒绝改动类工具（沿用 2.7.9 的工具清单）。
- 续跑 `continuation.mjs`：同时满足以下条件，才 `agent.followup(send('continue'))`：
  - 对话已空闲；
  - 上一轮正常结束（`turn/end` 的 reason 不是 aborted 或 error）；
  - status 为 confirmed，且任务未完成；
  - 没有卡在等；
  - rounds 未达上限，且未暂停。
  用户按停止 → 暂停，直到下一次有效互动。子代理不续跑。

## 6. 深睡 `lib/sleep/`

- 状态：`{ on, phase: 'off'|'idle'|'confirming'|'running'|'done', taskV, rounds }`，开关命令沿用 `deep-ptc-sleep`。
- 开关通知走 outbox（`wake: false`），等下一次有效互动后才发出。
- 任务被确认后，模型用 `task action=sleep` 发 sleep-confirm 卡（附摘要、自主规则、轮次、虚拟 DSH 配额）。用户选 start → running，续跑按深睡规则进行；用户选 revise → 退回给模型。
- 用户聊天消息 → 任务变成 was-confirmed，本次运行作废（phase 回到 idle），需要重新确认任务卡，再确认一次深睡。
- 不再借用官方 goal。

## 7. 项目卡

- 规则卡（setting R）注入上下文；记录卡（features F、requirements Q、tasks T）只注入一行索引，用 `project_cards read` 查阅。
- 提案改用账本中的 `project-proposal` 卡。项目存储里仍保留提案的 json，用于跨会话历史。

## 8. 功能树（settings）

`conversationCards`（卡片功能）→ `questionCards`（提问卡）→ `taskSystem`（任务系统）→ `deepSleep`（深度睡眠）；`conversationCards` 下另有 `projectProposals`、`mobileCards`、`noticeAnswers`。`projectCards` 独立；`pluginLab`（深度创造）→ `virtualDsh`（虚拟 DSH）；`notifySound` → `cardSound`（另需卡片功能）。

`effective(name)` 等于自己开且所有上层开。旧键 `taskBrief` 的值迁移到 `taskSystem`。预设：taskSystem 实际生效时去掉 command-goal 和 tool-goal 两行。

## 9. 客户端

- 账本格式兼容：展示卡、互动卡、提问卡沿用现有渲染器。
- 新增渲染器：task-ask（分组提问）、task-confirm（条目与原话并排，确认 / 逐条备注退回）、task-adjust（旧 / 新对比，逐行保留开关）、sleep-confirm、project-proposal（复用提案组件）。
- 等待栏（dock）：直接读账本里在等的卡，可以就地作答。
- 任务面板：显示最新任务卡与三态徽标，可查历史版本，旧任务书只读。
- 设置页：功能树，上层关闭时下层变灰。
