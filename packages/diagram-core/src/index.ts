/**
 * @digitalscopelab/diagram-core — DigitalScope Diagram 的领域核心层。
 *
 * P0 阶段仅建立包边界：SQL 解析、ER / UML 领域模型、图数据结构、
 * 布局与序列化等能力将在后续阶段于本包内实现，并统一通过此入口导出。
 *
 * 该包保持与 UI 框架、网络层无关，只依赖纯领域逻辑，
 * 以便 diagram-web 与未来的 api-server 侧转换服务共同复用。
 */

export const DIAGRAM_CORE_PACKAGE = '@digitalscopelab/diagram-core' as const
