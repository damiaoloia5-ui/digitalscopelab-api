# ADR-012: 陈氏 ER（Chen Notation）作为语义投影而非第二份图

日期：2026-09-05 · 状态：已接受（R7 实现）

## 决策

- Chen 不是独立文档：`projectChen(document) → ChenGraph` 是 v2 语义的纯投影（与 projectRelational 对偶）；
- 关联表策略：junctionPolicy（auto/keep-entity/convert-relation）+ per-entity overrides；AUTO 保守检测（≥2 FK、PK/UNIQUE 覆盖 FK、payload ≤4）折叠为 M:N 关系，payload 字段成为关系属性；业务实体不误折叠（有测试）；
- Chen 专属语义（weak/attributeKind/关系属性）挂在 semantic 上，编辑走统一命令栈；
- 布局：ELK 分层（实体+关系菱形作为二部图节点）+ 关系置两端中点回退 + 属性椭圆极角环绕（重叠外扩）；结果写回 views.chen（可撤销）；
- 渲染：自研 SVG（矩形/双矩形、菱形/双菱形、椭圆族：key 下划线/multivalued 双椭圆/derived 虚线、composite 父子连线、participation 单/双线、端点基数标签）；
- 切换：settings.notation + 双视图坐标分离（切回不丢布局）。

## 后果

- 同一份语义可同时出关系型图（数据库视角）与概念模型图（课程设计/报告视角）；
- Chen 坐标首次无值，由「整理 ◇」生成；用户手调坐标随文档保存。
