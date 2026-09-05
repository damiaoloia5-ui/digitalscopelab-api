# ADR-013：统一图形图种平台（UML 类图 / UML 时序图 / 流程图）

日期：2026-09-05 ｜ 状态：已接受（F1–F5）

## 背景

v0.10 的 DiagramDocument v2 只承载 ER（semantic.entities/relations）。F 轮冻结的三种新图
（类图/时序图/流程图）语义各不相同，但编辑能力（视口/拖拽/选择/命令栈/草稿/云端/导出/布局）
完全同构。约束：禁止十套编辑器、DiagramDocument 保持单一核心、项目→图模型不变。

## 决策

1. **semantic 判别联合**：`semantic = { kind: 'er', entities, relations, ... } |
   { kind: 'graph', elements, connections }`；`type ∈ ER | UML_CLASS | UML_SEQUENCE | FLOWCHART`。
   旧 v2 ER 文档（无 kind）在解析层自动注入 `kind:'er'`（z.preprocess），用户草稿/云端数据零迁移。
2. **通用图形模型**：GraphElement `{ id, kind, data }`、GraphConnection
   `{ id, kind, sourceElementId, targetElementId, data }`；元素/连线 kind 白名单按图种注册
   （graph-schema），data 由每图种 zod schema 校验（graph.ts）。
3. **视图槽约定**：图形图种固定使用 `views.relational` 作为唯一视图（positions+viewport），
   `views.chen` 为保留槽——schema 保持单一形状，避免按图种分叉 envelope。
4. **命令栈共享**：moveElement/applyLayout/setViewport/rename 与 ER 共用；
   增删元素（级联连线）/浅合并 data/增删连线/设置为图种命令（commands-graph），全部可撤销。
5. **编辑器平台共享**（diagram-web）：graph-editor store 工厂（每图种独立 Pinia id，草稿键
   `workbench-graph-<type>` 隔离）+ GraphCanvas（交互骨架）+ GraphInspector（字段规格驱动）
   + GraphEditorShell（页面骨架）；图种只注册：调色板/检查器规格/渲染器视图/布局引擎/解析器。
6. **渲染器按图种**：类图三隔间盒+UML 箭头标记、时序参与者+生命线+order 排布、流程图符号形状。
   表现属性全部内联（非 class 样式），导出克隆画布 SVG 即 WYSIWYG（剔除 .export-hide 交互装饰）。
7. **布局统一接口**：computeGraphLayout 按图种分派——类图/流程图 ELK 分层（类图继承边反向，
   父在上），时序图专用算法（参与者按消息首现排序，消息 Y=data.order）。

## 后果

- 三图种编辑器代码量 ≈ 一个图种的增量（渲染视图 + 解析器 + 规格注册）。
- ER 全链路零改动（ER 命令经 erSemanticOf 收窄，运行时误用立即抛可读错误）。
- 未来新图种（若解冻）只需：注册 kinds/schema + 渲染视图 + 布局 + 解析器，平台不动。
