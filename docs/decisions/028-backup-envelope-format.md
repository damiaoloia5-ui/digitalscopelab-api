# ADR-028：备份 Envelope 格式决策（保留自有 DSL Envelope，弃用 `.age` 后缀）

- 状态：已接受（Phase 6.8 Production Readiness）
- 范围：digitalscopelab-api（backup-crypto / backup 脚本 / Runbook）；影响生态备份产物命名
- 谱系：本 ADR 属安全域（Phase 6.1 谱系延续），正本在 api 仓；diagram/admin 副本目录不涉及（其 001–027 为平台谱系正本）

## 背景（Phase 6.7 审计发现）

Phase 6.1 起备份加密使用自有 Envelope：X25519 ECDH + HKDF-SHA256 KEM →
ChaCha20-Poly1305（AES-256-GCM 备选）DEM + DEK 独立 AEAD 包裹 + AAD 用途绑定

- 多接收方轮换 stanza + HMAC-SHA256 lookup key。容器为 JSON 编码，**并非**
  标准 age 工具的二进制 wire format，但产物后缀用了 `.age` —— 诱导运维误用
  `age -d` 解包失败、或误信 age 生态属性（passphrase recipient / STREAM 分块）。

## 选项评估

| 方案                     | 实现风险                                      | 迁移风险                          | 可审计性                                                          | CLI 互操作       | Node 支持           | 密钥轮换/多接收方                | 运维复杂度 |
| ------------------------ | --------------------------------------------- | --------------------------------- | ----------------------------------------------------------------- | ---------------- | ------------------- | -------------------------------- | ---------- |
| A. 标准 age              | 中（引入 age 解析器依赖或自实现 wire format） | **高**（存量密文需全量迁移/双读） | 高（公开规范）                                                    | ✅ 最佳          | 需第三方库          | age 原生支持                     | 低         |
| B. HPKE (RFC 9180)       | 中                                            | 高（同 A）                        | 高                                                                | 无 CLI 生态      | 库尚不成熟          | 需自建多接收方                   | 中         |
| C. libsodium sealed box  | 低                                            | 高（同 A）                        | 中                                                                | 无               | ✅ 成熟             | 多接收方需自建                   | 低         |
| **D. 保留自有 Envelope** | **无**                                        | **无**                            | 中（算法标准、容器自有——已在 6.7 完成实现级审计+14 例密码学测试） | 无（仅本仓 CLI） | ✅ node:crypto 原生 | ✅ 已实现并测试（重叠期 stanza） | 低         |

## 决策

**选 D：保留自有 Envelope**。理由：备份链已在 Phase 6.7 完成「备份→加密→解密→
恢复→CRC 校验」全链实测（三库行数/校验和全等）；为「标准化」之名在发布前重写
已验证的密码学路径，风险与收益不成比例。标准 age 迁移登记为未来可选项（在完成
兼容测试 + 存量备份迁移方案 + 恢复演练三前提之前不再评估）。

## 执行要求（本 ADR 生效条件）

1. **产物后缀改为 `.dslenc`**（如 `db-<ts>.sqlite.gz.dslenc`），全部脚本/测试/
   Runbook 同步；**禁止在任何文档/文件名/说明中暗示 age 兼容**。
2. 格式文档化：`DigitalScope Envelope Format v1`（见
   ENCRYPTED_BACKUP_RESTORE_RUNBOOK.md 附录）：JSON 容器字段、KEM/DEM 参数、
   AAD 用途串、多接收方 stanza 结构。
3. **format version 固定为 `v:1`**（容器首字段）；未来任何字段变更必须升版本号
   并保持旧版可读（向后兼容读取窗口 ≥ 1 个大版本）。
4. 解密 CLI 唯一入口：`backup-crypto.ts open|drill`。
