# Fresnica NSH Phase 2 验收文档（`0.20.0` / build `21`）

> 自动化验证结果：`scripts/check_i18n.py` **0 违规**（`ref=1850`, `DICT=744×3`）、`nsh check .` **0 错误**、`nsh test .` **`286/286` 通过**（`0` 条 `signal written in an effect` 告警）、单架构 **`arm64-v8a` APK = `19,809,076` B（`18.89 MB`）**（SHA-256 `a869593e43c790cb63aec18fb6a55eb11c36cc61210b7133c4013f42dfee3a33`）、双架构 E2E APK = **`40,317,814` B**（SHA-256 `d6f3f68fa1fab017addeeeda9731b926ad78835f82fbb49f2977dc28373095f2`）、Android 35 E2E **`ANDROID_E2E_PASS cold_ms=251 relaunch_ms=275 live_submitted=False fatals=0`**（模拟器当次网络闪断 `os error 101`，其余全部 `I18N_SCREEN_OK leaked=0` / `ZHTW_RELAUNCH_PERSIST_OK` / `FLAG_SECURE` / 生物识别保留均通过）。

---

## P2-1：NSH 高价值能力与性能

- [x] `nsh.json` 启用 `"android": { "allowBackup": false }`
- [x] `nsh.json` 配置 `localizedNames`（`zh-Hans` / `zh-Hant`）与 `schemes: ["web+stellar", "fresnica", "wc"]`
- [x] `App.tsx` 接入 `nsh/mobile` `BackHandler.on("press", ...)` 统一接管 Android 返回键
- [x] `HomeScreen.tsx` 与 `ActivityScreen.tsx` `<Scroll>` 接入原生下拉刷新（`refreshing` + `onRefresh` 强制同步）
- [ ] `ActivityScreen.tsx` 虚拟化 `<List>`（注：为避免 `<List>` 嵌套在 `<Scroll>` 内破坏手势与布局，当前保留 `<Scroll>` + 原生下拉刷新，后续历史条目 > 200 时再重构为单一外层 `<List>`）
- [x] 消除 `App.test.tsx` 中全部 `signal written in an effect` 调试告警（实测 **0 条**）

## P2-2：默认编译精简与自动化发布脚本

- [x] `ext/fresnica-native/Cargo.toml` 与 `ext/nsh-privacy-shield/Cargo.toml` 添加 `[profile.release]`（`opt-level = "z"`, `lto = "thin"`, `codegen-units = 1`, `strip = "symbols"`, `panic = "abort"`）
- [x] 提供 `scripts/build_release.sh`（自动跑 `check_i18n.py` → `nsh check .` → `nsh test .` → 单 ABI `arm64-v8a` APK / `--aab` / `--e2e` 双架构包）
- [x] 单架构 `arm64-v8a` 安装包体积 **`18.89 MB`**（< 20 MB 目标）

## P2-3：dApp 身份暴露（为 Stellar Wallets Kit PR 做准备）

- [x] `src/core/dappBridgeScript.ts` 保留 `window.freighter = true` / `window.stellar.wallet = "fresnica"` 兼容，同时暴露独立 `window.fresnica`（`isFresnica: true`, `name: "Fresnica"`, `version: "0.20.0"`, `protocolVersion: "1"` 及全部方法含 `signAuthEntry`）
- [x] 提交 `@creit.tech/stellar-wallets-kit` `FresnicaModule` PR 已记录到 `docs/MANUAL_TEST_CHECKLIST.md` TODO

## P2-4：Rust 防盲签硬门禁（安全核心）

- [x] 新增 `ext/fresnica-native/src/blind_sign.rs`
- [x] `prepare_dapp_tx_review`：有界 XDR 解析、SEP-0029 Memo 检查、撤单挂单核验、Soroban `InvokeHostFunction` RPC `simulateTransaction` 预演（失败显式标 `RISK_UNSIMULATED_CONTRACT`）、结构化风险评级与 `riskCodes`
- [x] 单次有效、120s TTL 的 Rust `review_id` 票据绑定 `(kind, network, wallet, xdr_b64, tx_hash)`；`sign_reviewed_external_xdr*` 与 `sign_reviewed_auth_entry*` 校验并消费票据
- [x] `DappSignSheet` 与 WalletConnect `wcPendingSign` 弹窗均展示风险标签并仅通过 `review_id` 签名

## P2-5：关键状态机下沉 Rust

- [x] **Session Lock 硬门禁**：Rust `BridgeInner.lock_gate` 在锁定态硬拒绝签名、导出、改密、HD 衍生等敏感操作（`ERR_SESSION_LOCKED`，已单测验证）
- [x] **`quote_policy` & `offer_policy`（`policy.rs`）**：整数 `i64` stroops 最优报价、30s 单调/墙钟双过期、`0..=1000` bps 滑点边界（已单测验证）
- [x] **`claimable_policy`（`policy.rs`）**：按账本时间评估 `ClaimPredicate`（已单测验证）

## P2-6：`zeroize` 审计与 TSX 侧安全加固

- [x] Rust 侧所有密码/私钥/助记词/WC 对称密钥与共享密钥统一使用 `Zeroizing`
- [x] TSX 侧敏感 signal（`unlockInput`、`wcSignPasscode` 等）在提交/关闭/切后台时清空
- [x] `AccountDetailsScreen.tsx` 复制私钥/助记词后 30 秒自动清空剪贴板，切后台立即清空
- [x] QuickJS/JS 内存边界已完整记录于 `docs/ARCHITECTURE_CHANGES.md`

## P2-7：WalletConnect v2 Sign 协议

- [x] 新增 `ext/fresnica-native/src/wc.rs`（纯 Rust `X25519` + `HKDF-SHA256` + `ChaCha20Poly1305` + `did:key` Ed25519 JWT + `redb` `wc_sessions`）
- [x] 新增 `src/state/walletConnect.ts`（NSH 原生 `WebSocket` Relay 客户端 + Mock 传输测试工厂，Test 47 通过）
- [x] 入站 `stellar_signXDR` / `stellar_signAndSubmitXDR` 强制经由 `prepare_dapp_tx_review`（`review_id`）
- [x] `DappScreen` 提供 WC 配对/提案批准/签名确认 UI；`Settings -> Connected dApps` 支持列出与断开 WC 会话

## P2-8：系统级 Deeplink（`web+stellar:` / `fresnica:` / `wc:`）

- [x] `sep7.rs` 新增 `web+stellar:tx?...` 解析（拒绝不安全 `callback`，已 Rust 单测验证）
- [x] 新增 `src/state/deepLink.ts` 并接入 `UrlScheme.on("open")` + `UrlScheme.url()` + 锁屏暂存队列（Test 46 `app.openWithUrl` 通过）

## P2-9：真 SWR 缓存 + 多节点 Failover + 交易补救

- [x] **真 SWR**：`get_cached_wallet_state` 同步直读 `redb`，后台并行拉取 `balances` + `history`，15s 前台节流（下拉刷新/交易后 `force: true`）
- [x] **多节点 Failover**：`fetch_balances` / `fetch_history` 按「当前 → 自定义 → 默认」自动故障转移
- [x] **动态手续费 `/fee_stats`**：15s 缓存，安全钳位 `100..=100_000` stroops（接入 `prepare_claim_balance` 与 `fetch_recommended_fee`）
- [x] **`tx_bad_seq` 自动重试**：`submit_prepared_custom_tx` 遇 `tx_bad_seq` 时重拉序列号、重建签名并重试一次
- [ ] **Fee-Bump 加速 UI**：已接 Activity 加速入口、最高 XLM 网络手续费复核，以及原有口令/生物认证。设备和实际网络行为仍待验收；开发回归不提交链上交易。

### Fee-Bump 验收范围

- 仅允许本机原先已签名、提交结果不确定、尚无确认且尚未过期的同账户 Classic V1 交易。旧记录缺少签名后的原始 XDR 时仍显示待确认，不提供加速。Soroban、外部 dApp 签名和现有 Fee-Bump 不进入此流程。
- Rust 只从本地待确认日志按网络、账户、原交易哈希取出已签名 XDR；验证同网络的原付款账户签名，不把有广播能力的原始信封交给 TS，不改变原交易操作或序列号。Activity 只显示手续费支付人、原费、交易哈希、网络和本次最高费用。
- 原费用按每操作计算，替换费至少为原每操作费的 10 倍，且计入外层操作及当前网络基础费。正式提交前复核状态、序列号、付款账户权限、余额和报价有效期，不因为行情变化擅自提高费用。用户关闭、后台、页面/账户/网络变化时丢弃审阅；失败或取消不重新签署原交易。
- 已开始提交的外层信封不自动重发。明确拒绝的低费可以重新审阅；结果不确定则追踪原与外层哈希，暂不允许重复加速。按现有网关与节点机制在后续交易历史刷新中核对实际状态。
- 活动页和设备验收仍需验证：短有效期、用户取消/重试、指纹提示、跨账户/网络切换、不同系统的交易审核，以及正式发布前针对测试环境核对外层与内层结果。未进行链上提交、真机或发布验收。


### WalletConnect relay configuration and acceptance

- The native build must receive Fresnica's Reown project ID as
  `FRESNICA_WC_PROJECT_ID`. Do not use a dApp's or a third-party test project ID.
  Without a project ID the wallet reports an unconfigured relay and does not open
  a production socket. Use an injected mock relay for offline verification.
- Approval requires a matching relay subscription, separate pairing and session
  topics, a relay publish acknowledgment and the peer's settlement acknowledgment.
  Sessions from older builds whose topic does not match the stored session key are
  not reactivated; pair those dApps again.
- The negotiated namespace currently supports Stellar sign-only. A proposal that
  requires sign-and-submit or state-change events is not approved as if those
  features were implemented. No relay mock result proves live interoperability.

### 2026-12-23 Android 35 敏感窗口补充验收（独立模拟器）

- 源码 **6bfdc2c3e5c504c36bde39bc65e474c5eaa8d6f8**，双 ABI debug APK SHA-256 `4e5f6809ecc5f75fa97377d9714c8f84894f1c78abe210ea54fb6d85aeb0fd0c`；核对已安装 base.apk 一致。Android API 35、ARM64、运行时页大小 16384。
- 合成账户：生成默认 24 词，先放弃草稿再用同一标签选择稍后验证；未备份标记如预期。随后在开发者模式将全局截图保护关闭，普通首页通过 Android 系统截图接口可见。
- 从账户详情完成备份入口验证口令并显示恢复材料，系统截图中央和底部区域均为纯黑（接近黑色像素比例 1.0000，各只有 1 种颜色）；关闭敏感窗口后普通页面可截图（中央和底部比例均 0.0000）。未保存截图或恢复材料。
- 这是指定旧构建的隔离 Android 模拟器实测，不能替代当前 HEAD 重新打包验收、真机录屏/任务切换、iOS 或其他敏感页面的独立验收。不影响日常原版模拟器，也未发送链上交易。


### WalletConnect reconnect and request journal verification

- Restored approvals only subscribe for the current, unlocked foreground signing
  account and network. The relay is not treated as connected until all requested
  session subscriptions acknowledge. Foreground recovery uses up to four
  retries (1/2/4/8 seconds after failed attempts); an unstable socket does not
  reset the limit. Scope loss or loss of the final approved session cancels retries.
- The local store claims request IDs atomically before showing any review. Only
  IDs and expiry are written, never XDR or signing credentials. Reloading Settings,
  reconnecting, or restarting the app cannot reopen a request recorded by this build.
  Without a request deadline the ID is retained until the session expires;
  otherwise it is retained through expiry and the relay delivery window. Full or
  unreadable journals fail closed. Requests from an older build that had no
  durable journal cannot be recognized retrospectively.
