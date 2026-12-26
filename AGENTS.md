# Fresnica NSH Agent Rules

## 沟通原则（最高优先级）
- **回答简洁有力、直奔重点、不啰嗦。** 结论先行，少铺垫、少免责套话。
- **涉及功能删减、简化、取舍或架构偏离原版时，必须先请示用户确认，禁止擅自静默降级。**
- **严禁触碰** `/opt/fresnica/ref-mobile`、`/opt/fresnica/work/nsh-poc-20261214` 与 `/opt/fresnica/fresnica-nsh`。

## 复刻硬门禁（全文见 `docs/REPLICATION_STANDARD.md`）
- **禁止口径**：禁用整体百分比；禁止执行模型自行宣布“复刻完成 / 可发布”；只报客观分母、证据路径与未通过/阻塞项。
- **源码复用反偷懒机检（schema v2）**：
  - 原版 `ref-mobile/src/` 全部非测试文件初始必为 `auditStatus="UNAUDITED"`，严禁按目录批量标 `VERIFIED`。
  - 每条 `VERIFIED` 必须绑定真实 `refBlobSha`、具体 NSH 目标文件的 `blobSha` + `lines` + 真实存在的 `symbols`，以及 `l2_tests.refs` 中真实存在的测试文件与测试名；源文件或目标文件改动自动触发 `STALE` 拦截。
  - 严禁跨超过 3 个 `VERIFIED` 文件复写同一句模板 `l1_source.note`；`RN_HOST_ONLY` 必须逐条注明具体 RN 依赖与真实 NSH 替代文件。
  - 批次交付必须通过 `python3 scripts/check_parity_ledger.py --module <batch> --strict` 并经独立只读抽检/外审复核，执行者不得自审自过。
- **五层验收**：单模块须同时满足「源码对齐 → 逻辑对齐（含负向/故障回归）→ 跨页联动与后台静默刷新 → 体验与三语/深浅色 → 同哈希 APK 真机/设备系统中断验收」方可标 `PASS`。
- **P1 阻塞红线**：任一 P1（安全边界、资金安全、dApp 原生可信来源/回执、权限中断崩溃）未关闭，整包保持 `BLOCKED`。
- **原生缺口原则**：优先用独立 NSH 原生模块（如 `ext/nsh-privacy-shield`、`ext/nsh-trusted-webview`）补齐，不空等上游、不降级安全边界。
- **纯 TS 强制直用（VERBATIM-First）**：`ref-mobile/src/` 中无 RN/Expo/原生插件依赖的纯 TS 文件**严禁重写**，必须原样按相对路径复制到 `src/core/ref/`（`blobSha === refBlobSha`），由 `scripts/check_parity_ledger.py` 自动机检拦截。
- **Port 适配优先，禁止重造业务编排**：依赖 `capabilities/ports/*` 或 `*Repository` 的纯 TS 编排文件，必须为 `FresnicaBridge`/NSH 原语编写薄 Port 适配器并直接挂载原版文件，禁止在 `wallet.ts` 或 `src/state/**` 中重写同类编排逻辑。
- **反死拷贝与反假包装机检（App.tsx Value Reachability）**：`scripts/check_parity_ledger.py` 从唯一根 `App.tsx` 做值级可达性追踪（排除 `import type` / `export type`），并校验导出符号真实被调用；死拷贝、零调用包装函数、伪造代理 signer（如假 `signMessageWithSystemAuth`）一律禁止。纯 TS 无 React/RN/Expo/原生值依赖的文件标 `RN_HOST_ONLY` 直接判失败。静态机检不冒充证明运行期返回值语义：每个纯 TS `VERBATIM` 条目必须绑定至少一条 `src/core/ref/__tests__/` 之外的 `kind: "consumer-output-dependence"` 消费者运行时结果依赖测试。
- **原版单测先行迁移**：每引入一批 `VERBATIM` 文件，必须先将 `ref-mobile` 对应 `__tests__/*.test.ts` 经 `src/core/ref/__tests__/jestShim.ts` 迁入并跑通，再补 NSH 特有故障/并发回归。
- **重写例外如实记账（不追求零例外演戏）**：仅当 NSH/Rust 底层能力模型与原版根本不兼容（如原子交易、持久撤销队列、无 JS 私钥互斥门）时允许偏离，须经用户确认、如实标 `ADAPTED`/`PORTED` 并填写 `rewriteJustification`（>=40 字），允许 `REWRITE_EXCEPTIONS > 0`。
- **模块化拆分约束**：禁止继续向 `src/state/wallet.ts` 堆砌新领域的状态机和业务逻辑。后续每个 Batch 在实现或修复时，必须把该领域的纯逻辑状态机沉淀到 `src/core/<domain>.ts`，把响应式状态与原生适配器封装到 `src/state/<domain>/` 下的独立小模块（无循环依赖），`src/state/wallet.ts` 仅作为向后兼容的编排与重导出门面。

## 按需编译与构建缓存管理

- 每轮修改先看实际差异和受影响的构建输入。纯文档修改做文档检查。仅改 TS/TSX 逻辑、文案或样式时，优先热重载、类型检查和相关测试。连续小改合并验证，避免每次保存都触发完整原生构建。
- Rust、原生桥接、SDK、依赖锁、构建配置或需要重新打包的资源发生变化时，对受影响的模块、平台和 ABI 做增量构建。仅在缓存失效、增量结果可疑或验证要求明确时做干净重构建，并记录原因。复用结果前核对源码、工具链、依赖、目标和配置。合入、发布及原生验收仍须满足现有门禁和对应版本的证据要求。
- 开工时记录本任务新建的临时构建路径，优先复用工具链支持的兼容缓存。并行任务隔离可写输出。任务完成、失败或取消时，先保存验收证据和排障资料，再及时清理本任务独有、可重建且不再用于重试或恢复的临时中间文件。
- NSH 的 Rust Debug 历史产物须按构建指纹与依赖关系判断，保留有效的 test、describe 及其依赖和增量缓存。清理前核对真实路径、符号链接、共享引用、构建进程、文件占用和工具锁。保留当前及其他工作副本需要的缓存、源码、本地改动、模拟器数据、签名材料、交付包、截图、日志和测试报告。归属或依赖不明、仍在使用或超出授权范围时保留并说明原因。禁止按目录年龄或大小批量删除、清空共享缓存或强制移除工作副本。
- 收尾说明实际构建与验证范围、清理内容及待处理项。执行清理时记录前后磁盘可用空间，按实测净变化报告。
