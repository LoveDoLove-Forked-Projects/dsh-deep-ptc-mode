# dsh-deep-ptc-tui

dsh-TUI 的 Deep PTC 终端版。它与同仓库根目录的 **dsh-deep-ptc-mode** 是**两个平行版本**：同一份内核（任务卡、项目卡、对话卡片、深度睡眠、技能、工具与 preset），不同的界面。

| 包 | 版本 | 面向 | 不含 |
| --- | --- | --- | --- |
| dsh-deep-ptc-mode | 2.7.8 | DeepSeek Harness 桌面/网页 | TUI 面板与终端对话框 |
| dsh-deep-ptc-tui | 2.7.8-tui | dsh-TUI 终端 | 桌面通知、提示音、DSH Go 镜像、网页路由；深度创造模式与虚拟 DSH 长期不做 |

两个版本每次同步发版：例如 2.7.8 与 2.7.8-tui。TUI 版只装配终端需要的行；普通版不包含 TUI 适配。按长期策略（项目卡 R34），TUI 版不做深度创造模式与虚拟 DSH。

## 终端里有什么

- **侧栏四个面板**：Deep PTC（任务卡条目、验收进度、待确认）、项目卡（卡片与提案）、技能（本次上下文加载的技能）、PTC 状态（深睡、余额说明、等待项）。
- **卡片交互**：任务卡逐条审阅用原生对话框；更换/撤销卡用全屏场景（逐项勾选、回车提交、Esc 关闭）；项目提案、ui_card 与 ask_user 用对话框处理。
- **状态行**：提示框上方显示验收进度与等待项数量。
- **命令**：/ptc、/ptc-review、/ptc-change、/ptc-project、/ptc-card。
- **聚焦面板按键**：r 审阅、c 更换卡、p 项目卡、a 通用卡。

## 安装

先安装 dsh-TUI，再把 TUI 包装进 dsh-tui profile：

    dsh plugin --profile dsh-tui add dsh-deep-ptc-tui@2.7.8-tui

TUI 版依赖同版本的 dsh-deep-ptc-mode（共享内核），装 TUI 包时会一并安装主包作为依赖。**不要**再把普通版 dsh-deep-ptc-mode 作为单独的 bundle 装进同一个 profile：TUI 包的 patch 已经插入内核行，重复会出现同一个行 id。普通版只用于普通 DeepSeek Harness profile。

## 余额

余额查询在 2.7.4 起已从内核移除；终端状态面板如实标注「2.7.4 起已下线」，不恢复后台查询。

## 许可

MIT。
