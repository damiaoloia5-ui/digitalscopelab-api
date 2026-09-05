/**
 * @digitalscopelab/diagram-core — DigitalScope Diagram 的领域核心层。
 *
 * 当前能力（P3）：MySQL DDL 解析（词法 + 递归下降）与 ER 中间模型。
 * 后续在此追加：DiagramDocument 模型（P4）、命令栈、布局与序列化。
 *
 * 该包保持与 UI 框架、网络层无关，只包含纯领域逻辑，
 * 以便 diagram-web 与未来的服务端转换服务共同复用。
 */

export const DIAGRAM_CORE_PACKAGE = '@digitalscopelab/diagram-core' as const

export * from './sql'
