# ADR-016：UML 时序图专用语义模型

日期：2026-09-06 ｜ 状态：已接受（C3）

## 背景

v0.11 把时序图塞进自由 Graph（actor/participant 元素 + message 连线）。
时序本质是「参与者列 × 消息行」的网格：Y 轴由消息 order 决定，激活条是生命线
上的区间对象，组合片段（alt/opt/loop）是跨参与者的矩形区间——与节点-连线模型
不同构。强行统一会让编辑器语义失真。

## 决策

1. semantic 判别联合新增第三分支 `{ kind: 'sequence', participants, messages,
   activations, fragments }`：
   - participant：id/kind(actor|participant)/name/stereotype
   - message：id/kind(message|return|self-message)/source/target/label/order
   - activation：participantId + [fromOrder, toOrder] 闭区间
   - fragment：type(alt|opt|loop) + condition + [fromOrder, toOrder] + participantIds
2. 消息 Y、激活条、片段框全部由 order 区间推导（渲染与导出共用同一推导，
   不存冗余坐标）；参与者水平位置存 views.relational.positions。
3. v0.11 graph 语义的 UML_SEQUENCE 文档在解析层（z.preprocess）自动升级为
   sequence 语义——用户草稿与云端数据零丢失。
4. schema 只阻断 error 级问题（引用缺失/区间颠倒）；warning/info（空片段、
   同号 order、缺文本）留给编辑器提示层。
5. 公共能力复用：命令栈/草稿（同键自动升级）/云端/导出（克隆 SVG）/统一埋点；
   布局与编辑器专用（sequence-editor store + SequenceCanvas/Inspector）。
6. GRAPH_DIAGRAM_TYPES 收窄：UML_SEQUENCE 移出自由图形平台。

## 后果

- DSL 升级支持 activate/deactivate 与 alt/opt/loop…end 块（嵌套；未闭合按最后
  一条消息收尾并如实提示）。
- 消息重排 = order 交换（一条命令一次撤销）。
- 未来若增加协作图等时序族图种，可共享 participants 概念。
