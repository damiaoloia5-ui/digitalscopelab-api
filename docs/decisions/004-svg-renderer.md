# ADR-004: 自研 SVG 渲染器（客户端优先）

日期：2026-09-05（计划）· 状态：已接受（实现见 Phase 5）

## 背景

编辑器是核心产品。候选：Vue Flow / AntV X6 等图编辑库（HTML 节点、自带交互）vs 自研 SVG 渲染。生产约束：客户端优先（解析/布局/渲染/导出全在浏览器），云端只存 JSON。

## 决策

**自研 SVG 渲染**（Vue 组件输出 `<svg>`：实体为 rect+text 组合，边为 path）：

- 导出无损：SVG 序列化即导出物，PNG 由 SVG→canvas 栅格化，无 html-to-image/foreignObject 兼容性坑。
- 视觉完全可控：ER 表格排版（字段徽标、对齐、度量）需要精确控制，HTML 节点反而受限。
- 无重型依赖：diagram-web 保持轻量；交互（pan/zoom/drag/框选）基于 viewBox 变换与 pointer events 自实现。
- 与 ADR-002 一致：渲染层只是 Document 的投影。

## 后果

- 需要自实现编辑交互（约千行级），换取导出质量与长期可控性；若未来交互复杂度失控，可在渲染层引入库而不动 Document。
