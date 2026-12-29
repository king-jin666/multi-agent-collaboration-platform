# CreateTask · UI 设计规范

本软件负责生成多 Agent 协作开发项目。以下规则由 CreateTask 统一维护，并会写入每个生成项目的
`CLAUDE.md` 与 `Agents/WorkFolder/AGENTS.md`。

## 技能位置

- `ui-ux-pro-max`：`./skills/ui-ux-pro-max`
- `qt-ui-design`：`./skills/qt-ui-design`
- `unslop`：`./skills/unslop`

## 强制调用规则

1. 任何界面、页面、控件、表格、图表、3D 视图或交互改动前，先调用 `ui-ux-pro-max`，确定设计系统、配色、字体、间距、图表与 UX 规则；数据密集型界面优先查 `--domain ux`、`--domain chart`。
2. Qt / QML / Qt Widgets / PyQt 项目同时调用 `qt-ui-design`，按其设计原则、控件风格、字体比例、动效预算与无障碍清单执行。
3. HTML / Web 界面完成后调用 `unslop` 做一次去 AI 味与视觉打磨；现有界面显得模板化时也先调用它。
4. 自动化 / HMI / 监控 / 报警界面遵循 ISA-101：报警颜色只用于报警，禁止无意义动画与闪烁，关键画面 1-2 次点击可达，数字带工程单位。
5. 多语言界面：文案与数字格式分离，预留 RTL 与长文本空间，禁止把文字画进图片。
