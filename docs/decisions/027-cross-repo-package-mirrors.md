# ADR-027：跨仓共享包——所有者 + 受控镜像 + 漂移校验

- 状态：已接受（2026-09-07，生态治理指令 D1 确认）
- 影响范围：跨 digitalscopelab-api / admin / diagram 三仓的共享内部包
- 关联：ADR-026（拆分）；模式原型为 ADR-023（blog schema 受控镜像 + 校验脚本）

## 背景与动机

ADR-026 拆分后，原 platform 的 7 个内部包中有 5 个被 2 个以上仓消费。
生态既有规则禁止跨仓 import 代码，亦不引入私有 npm registry / 共享仓
（决策 D1：方案 A）。因此采用与 ADR-023 相同的受控镜像模式。

## 决策

### 所有权表（演进权归属）

| 包                            | 所有者（Owner） | 镜像（Mirror） | 理由                                                                             |
| ----------------------------- | --------------- | -------------- | -------------------------------------------------------------------------------- |
| @digitalscopelab/types        | **api**         | admin、diagram | API 契约事实源在服务端                                                           |
| @digitalscopelab/api-client   | **api**         | admin、diagram | 封装 API 应答约定，与 types 同组                                                 |
| @digitalscopelab/diagram-core | **diagram**     | api            | 编辑器驱动模型演进；api 仅用于云端文档校验（serialize/deserialize）              |
| @digitalscopelab/ui           | **diagram**     | admin          | 2/3 消费 app 在 diagram 侧                                                       |
| @digitalscopelab/config       | api（参考副本） | admin、diagram | tsconfig 基线 + public-env 契约；`src/version.ts` 为各仓自盖版本戳，**允许分叉** |
| @digitalscopelab/analytics    | diagram         | 无             | 单仓消费                                                                         |
| @digitalscopelab/utils        | api             | 无             | 单仓消费                                                                         |

### 镜像纪律（强制流程）

1. 共享包的任何修改**只在所有者仓进行**；
2. 同一变更集内同步全部镜像（目录级复制 `packages/<pkg>/`）；
3. 运行 `node scripts/check-contracts-sync.mjs`（工作区根）必须通过；
4. 以上三步完成才允许 commit（所有者仓与镜像仓各自的语义化 commit）。

### 校验工具与豁免项

- 工具：`scripts/check-contracts-sync.mjs`（工作区根，只读比较）。
- 比较 `packages/<pkg>/` 下全部文件，**豁免**：
  - `package.json`（各仓 version/devDependencies 允许合法分叉，
    例如 ui 在 admin/diagram 侧声明 config devDependency）；
  - `config/src/version.ts`（每仓 postinstall 版本戳，ADR-018）。
- drift → exit 1 并列出第一处差异文件与行号。

## 后果

- 正面：无新增基础设施；与 ADR-023 流程心智一致；镜像失败在门禁暴露。
- 代价：diagram-core / types 演进需跨仓同变更集提交，流程成本明确存在；
  这是 D1 决策（拒绝私有 registry / 共享仓）的已知取舍。
- 若未来共享成本超过收益，可升级为私有 registry + 发版流程（需新 ADR 取代本决策）。
