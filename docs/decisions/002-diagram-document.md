# ADR-002: DiagramDocument 作为核心领域模型

日期：2026-09-05（计划）· 状态：已接受（实现见 Phase 4）

## 背景

平台未来支持 ER、UML 类图、时序图、流程图等多种图类型。若让某个 Vue Canvas 库的内部状态（节点实例、边对象）成为持久化格式，未来更换渲染方案或支持新图类型时数据将无法迁移。

## 决策

- 建立框架无关的纯数据模型 **DiagramDocument**：`{ version, type, nodes[], edges[], viewport, settings, metadata }`。
- `type` 为开放联合（当前仅 `'ER'`），node/edge 带 `kind` 判别字段，向 UML 等类型扩展时不改外层结构。
- 校验用 zod（diagram-core 内），持久化（云端、草稿、导入导出）一律经过 `validateDocument`；`version` + 迁移注册表（`migrateDocument`）承载未来格式升级。
- 渲染层（Vue 组件）只做 Document → 视图的映射；编辑操作以**命令（command）**形式作用于 Document（可 undo/redo），不直接改视图状态。

## 后果

- Document 是长期数据契约，字段新增必须走版本化思考；渲染器可整体替换；服务端只存 JSON 不理解渲染。
