# @digitalscopelab/diagram-core

DigitalScope Diagram 的领域核心层。

**当前状态（P0）：仅建立包边界，不包含任何业务实现。**

后续阶段将在此包内实现（并保持与 UI 框架解耦，可同时被 diagram-web 与服务端转换服务复用）：

- SQL 解析与结构提取
- ER / UML 领域模型与图数据结构
- 图布局、导入导出与序列化

边界约定：与渲染、路由、网络相关的代码放在 `apps/diagram-web`，不放本包。
