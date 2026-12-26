# Fresnica NSH 复刻验收标准（硬门禁）

## 1. 禁止口径
- 禁用整体百分比（如“93% 完成度”）。
- 禁止执行模型自行宣布“复刻完成 / 可发布”。只允许报分母、证据路径和未通过项；最终结论由用户或独立审查方给出。
- 未经用户书面确认，禁止删减、简化原版功能或保留“只有开关没有实现”的空壳入口。

## 2. 源码复用硬门禁（原版文件核销表 `docs/PARITY_LEDGER.json`）
- 原版 `ref-mobile/src/` 下每个非测试 `.ts`/`.tsx` 文件必须登记且仅允许 5 种状态：
  - `VERBATIM`：原样复用（允许路径/类型垫片）
  - `ADAPTED`：仅改宿主接口或 NSH 组件适配（目标文件必须存在）
  - `PORTED`：下沉 Rust 实现（目标 Rust 模块必须存在并对应原版测试向量）
  - `RN_HOST_ONLY`：React Native / Realm / RN 原生宿主专属胶水（在 NSH 中由框架或独立原生扩展替代，须指明对应替代）
  - `BLOCKED`：底层平台缺能力（必须写明复现方式与阻塞原因）
- 由 `python3 scripts/check_parity_ledger.py` 机检，未登记文件数必须为 `0`，且所有声明的目标路径必须真实存在。
- Rust 仅负责密钥、安全、签名与原生计算；状态机、缓存、去重、事件订阅、静默刷新策略随原版逻辑一并迁移。

## 3. 五层逐项验收（全部通过才可标记单个模块 PASS）
1. **源码对齐**：对照固定版本原版源码逐项登记，无漏项、无静默降级。
2. **逻辑对齐**：原版全量单测作为分母（报 `M / 全量 N`）；资金与安全链路必须包含负向/故障用例（断网、丢回执、重启恢复、切号/切网旧回包丢弃、伪造来源拒签）。
3. **联动对齐**：按跨页面闭环验证（首页余额→共享缓存→Send→审核→签名→提交→追踪→余额与 Activity 同步；后台自动刷新默认静默、不抢全局 loading）。
4. **体验对齐**：加载耗时（禁重复请求拖成长期 Syncing）、反馈、中/英/繁文案、浅/深色、长文本换行、空态/错误态、触控与无障碍。
5. **真机/设备验收**：记录与代码对应的 APK 哈希，实测系统级中断（相机权限授权返回、系统指纹弹窗、锁屏/防截屏、前后台切换、真实 dApp 连接/授权/签名/回调/断开）。

## 4. 阻塞项规则
- 任一 P1（安全边界、资金丢失/错签、dApp 来源校验、权限崩溃）未通过，整包保持 `BLOCKED`，不得报可上线。

## 5. 反偷懒硬防范（v2 台账与职责分离）
1. **未实审默认 `UNAUDITED`**：禁止批量填表自动通过；`--strict` 只要 `UNAUDITED / DIFF_FOUND / BLOCKED / STALE > 0` 即失败。
2. **指纹与符号绑定**：机检实时校验 `refBlobSha`、`target.blobSha`、目标行号范围、导出/对应符号存在性及 `l2_tests.refs` 测试名存在性；任一文件变更自动降级 `STALE` 重审。
3. **禁止模板敷衍**：同一 `l1_source.note` 重复覆盖超过 3 个 `VERIFIED` 文件直接失败；`RN_HOST_ONLY` 必须逐条指明具体 RN 宿主胶水与实际 NSH 替代。
4. **填表与复核分离**：每个模块完成后必须由独立只读审查者（独立只读子代理或外部评审）按台账逐文件复核源码与测试，发现失实立即打回 `DIFF_FOUND`。

## 源码直用与反重写硬门禁（VERBATIM-First）

1. **纯 TS 强制直用**：凡 `ref-mobile/src/` 下零 React/RN/Expo/原生插件依赖的文件，必须原样复制到 `src/core/ref/`（字节级 `blobSha === refBlobSha`），不得另行重写。
2. **Port 适配优先**：依赖 `capabilities/ports/*` 或 `*Repository` 的纯 TS 编排模块，必须先补薄 NSH Port 适配器（如 `src/state/security/nshSecurityPorts.ts`）直接运行原版模块，严禁在 `wallet.ts` 或 `src/state/**` 重造业务编排。
3. **反死拷贝与反假包装机检**：`scripts/check_parity_ledger.py` 严格从 `App.tsx` 单根做值级静态可达性追踪（排除 `import type` / `export type`），校验 `VERBATIM` 调用链与目标符号真实被调用（拦截 `DEAD COPY` / `DEAD WRAPPER`），并拦截被误标为 `RN_HOST_ONLY` 的纯 TS 文件（`MISCLASSIFIED RN_HOST_ONLY`）；严禁为凑指标构造假 signer 或死包装。静态机检无法证明调用返回值未被丢弃，因此每个纯 TS `VERBATIM` 条目还必须绑定 `src/core/ref/__tests__/` 之外的 `kind: "consumer-output-dependence"` 消费者输出依赖运行时测试。
4. **诚实例外记账**：经用户确认的底层原生边界例外如实登记为 `ADAPTED`/`PORTED` 并填写 `rewriteJustification`（不少于 40 字），报告显式输出 `REWRITE_EXCEPTIONS`；不再以 `REWRITE_EXCEPTIONS=0` 为目标。
5. **原版单测先行迁移**：每批 `VERBATIM` 模块须先迁入并跑通 `ref-mobile` 对应 `__tests__/*.test.ts`（通过 `jestShim.ts`），再叠加 NSH 原生边界与故障回归。
