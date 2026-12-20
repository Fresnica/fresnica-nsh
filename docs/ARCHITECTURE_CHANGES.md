# Fresnica NSH 架构变更说明（供原 `ref-mobile` 开发团队对接）

> 对应版本：`0.20.0`（build `21`）
> 基准对比：React Native `Fresnica Mobile @ de7dbc40`

本文档记录 Phase 2 中由 TSX 迁移/下沉至 Rust 的核心安全与状态机边界，以及新增的对外协议接口，方便原团队后续同步规则与复核。

---

## 1. Rust 防盲签审查票据机制（`ext/fresnica-native/src/blind_sign.rs`）

### 变更原因
原版在 JS 层解析/审查 XDR 后再调用原生签名，JS 与原生之间缺乏密码学绑定。Phase 2 在 Rust 边界引入单次有效的审查票据（`review_id`）：

1. **`prepare_dapp_tx_review(network, wallet, xdr_b64, origin)`**
   - 执行有界 XDR 解码（`TxV0` / `TxV1` / `FeeBump`）与 `txHashHex` 计算。
   - 执行 SEP-0029 目标账户 `memo_required` 核验与 Classic 撤单真实挂单核验。
   - 对 Soroban `InvokeHostFunction` 发起 RPC `simulateTransaction` 预演，提取调用合约、函数名、授权条目与资产转移事件摘要；若 RPC 失败或模拟异常，不静默放行，显式返回 `RISK_UNSIMULATED_CONTRACT`。
   - 返回结构化风险等级（`low` / `medium` / `high` / `critical`）与 `riskCodes` 数组（Rust 不硬编码多语言文案，由 TSX `i18n` 映射）。
   - 在 Rust 内存签发 `review_id`（绑定 `tx_hash + network + wallet + xdr_b64`，120 秒单调时钟 TTL）。
2. **`sign_reviewed_external_xdr*` / `sign_reviewed_auth_entry*`**
   - 强制校验 `review_id` 存在、未过期且与传入 `(tx_hash, network, wallet, xdr_b64)` 完全一致；签名成功后立即销毁票据，杜绝篡改、重放与绕过审查（TOCTOU）。

---

## 2. 下沉至 Rust 的状态机（`policy.rs` + `bridge.rs`）

| 原 TS 模块（`src/core/ref/`） | Rust 落点 | 下沉收益 |
|---|---|---|
| `sessionLockState.ts` | `BridgeInner`（`app_lock_enabled`, `session_locked`） | 锁定态不再仅靠 UI 遮罩；Rust 强制拒绝所有签名、导出、改密、HD 衍生与 WC 请求（`ERR_SESSION_LOCKED`） |
| `quotePolicy.ts` / `offerPolicy.ts` | `ext/fresnica-native/src/policy.rs` | 原生 `i64` stroops 精确比较、30s 单调/墙钟双过期、`0..=1000` bps 整数滑点，与 `prepare_swap` / `prepare_offer` 强绑定 |
| `claimablePredicate.ts` / `claimableTiming.ts` | `ext/fresnica-native/src/policy.rs` | 优先按 Horizon 账本时间判定解锁/过期，防设备改时钟误导签名 |
| `dappTransactionIntent.ts` / `dappFeeBumpReview.ts` / `checkDappPaymentMemo.ts` | `ext/fresnica-native/src/blind_sign.rs` | 结合 `review_id` 形成防盲签闭环 |

**保留在 TSX 的模块**：`formatDisplayAmount`、`activityRowPresentation`、`homeAssetFilters`、`swapDisplay` 等纯展示/筛选/格式化逻辑继续留在 TS，零序列化开销且完整保留原版 202 条纯 TS 单测。

---

## 3. `zeroize` 与 TSX / QuickJS 安全边界说明

- **Rust 侧**：所有密码、私钥、助记词、解锁密钥及 WalletConnect v2 `symKey` / ECDH 共享密钥均通过 `zeroize::Zeroizing` / `ZeroizeOnDrop` 在作用域结束时清零；`tx_bad_seq` 自动重试在同一个解锁密钥作用域内完成。
- **TSX / QuickJS 侧物理限制**：JS 字符串不可变且由 GC 回收，无法从应用层主动清零内存。因此：
  1. 表单敏感 signal（密码、私钥、助记词、导出明文）在提交 `finally`、弹窗关闭及切后台（`lifecycle() === "background"`）时立即置空，缩短驻留窗口；
  2. 复制私钥/助记词后 30 秒自动清空剪贴板，切后台立即清空；
  3. Android 开启 `android.allowBackup: false`，防止系统云备份落盘数据；
  4. 日常签名默认引导生物识别 `system_auth`，尽量避免在 JS 堆中出现明文密码。

---

## 4. dApp 身份暴露（`window.fresnica`）与 Stellar Wallets Kit

`src/core/dappBridgeScript.ts` 在保留 `window.freighter = true`、`window.stellar.wallet = "fresnica"` 与 `window.freighterApi` 兼容的同时，暴露独立命名空间 `window.fresnica`：
- 属性：`isFresnica: true`、`name: "Fresnica"`、`version: "0.20.0"`、`protocolVersion: "1"`
- 方法：`isConnected()`、`getAddress()`、`getNetwork()`、`signTransaction(xdr, opts)`、`signAuthEntry(entryXdr, opts)`、`signMessage(message, opts)`
- 信封：`FRESNICA_DAPP_MSG_REQUEST` / `FRESNICA_DAPP_MSG_RESPONSE`（兼容 `FREIGHTER_EXTERNAL_MSG_REQUEST` / `RESPONSE`）。
- 后续向 `@creit.tech/stellar-wallets-kit` 提交 `FresnicaModule` PR 时，建议以 `window.fresnica?.isFresnica === true || window.stellar?.wallet === "fresnica"` 作为探测条件。

---

## 5. WalletConnect v2 Sign 架构

- **Rust 密码学与会话内核（`ext/fresnica-native/src/wc.rs`）**：纯 Rust 实现 `X25519` + `HKDF-SHA256` + `ChaCha20Poly1305` Type 0/1 封包、`did:key` Ed25519 Relay Auth JWT、CAIP-2（`stellar:pubnet` / `stellar:testnet`）提案与 `redb` `wc_sessions` 持久化。
- **TSX 传输层（`src/state/walletConnect.ts`）**：驱动 NSH 原生 `WebSocket` 对接 Relay（`irn_subscribe` / `irn_publish` + 重连），支持无头测试注入 Mock 传输。
- **安全复用**：所有入站 `stellar_signXDR` / `stellar_signAndSubmitXDR` 请求一律经由 `blind_sign.rs` 的 `prepare_dapp_tx_review` 签发 `review_id` 后才能签名。

---

## 6. SWR 缓存、Failover 与交易补救

- **真 SWR**：`get_cached_wallet_state` 同步读取 `redb`（0ms 首帧），后台并行拉取 `balances` + `history` + `claimables`，加 15s 前台节流（下拉刷新/交易后 `force: true`）；**Swap 报价与订单簿不做可执行缓存**。
- **多节点 Failover**：按「当前选中节点 → 自定义节点 → 内置默认节点」顺序自动故障转移，切换时校验网络 passphrase。
- **动态 Gas（`/fee_stats`）**：15s 缓存，安全钳位 `100..=100_000` stroops。
- **`tx_bad_seq` 重试**：仅重试 1 次，重拉序列号后于 Rust 内重建签名并提交。
- **Fee-Bump 加速**：支持对已提交/待确认交易包裹更高 `outer_fee` 并重提。
