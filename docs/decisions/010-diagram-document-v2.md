# ADR-010: DiagramDocument v2（一份语义 + 双 notation 视图）

日期：2026-09-05 · 状态：已接受（R5 实现）

## 背景

支持 Relational（关系型表结构）与 Chen（概念 ER）两种表示法，同时不允许两套相互漂移的数据，且 v1 云端数据必须无损打开。

## 决策

- **semantic**：实体/字段/关系语义唯一来源（含 Chen 专属语义：weak、attributeKind、关系属性、junction 策略）；
- **views**：`{ relational, chen }` 各自 `positions + viewport`，坐标按表示法分离，切换互不覆盖；
- **projectRelational**：semantic → v1 形状投影，现有渲染/路由/导出零改动复用（几何与度量同源）；
- **命令体系 v2**：所有编辑写 semantic/views；`CommandStack.size` 改 getter（修复 v1 冻结值）；删除 v1 已知缺陷命令（removeFieldCommand revert 失效）；
- **迁移**：`migrations[1] = migrateV1ToV2` 真实注册表；v1 云端 JSON 读取时自动升级并通过 v2 校验；
- 语义推断（cardinality/participation）带 `inferred` 标记，用户编辑后置 false。

## 后果

- 云端保存的 v1 文档在读取端迁移（服务端写入前统一 normalize 到 v2）；旧客户端不再兼容（本阶段无外部用户）。
