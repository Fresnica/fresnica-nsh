# Fresnica Mobile → NSH 复刻规则与文件清单

> 基准上游：`/opt/fresnica/ref-mobile` (`de7dbc40`，共 649 个生产 TS/TSX 文件，另含 394 个测试/声明文件)。
> 目标仓库：`/opt/fresnica/fresnica-app`（NSH `0.10.1` + Rust `fresnica-client` + `ext/fresnica-native`）。

## 核心复刻原则（铁律）

1. **直接复用优先（0% 逻辑改写）**：纯 TS 的状态机、校验规则、筛选器、阈值、公式和展示规则一律原版拷入 `src/core/ref/`，仅允许调整同目录相对 import 路径。
2. **轻量适配次之（5%~20% 边界适配）**：依赖 `Gateway`/`Repository`/`Signer` 接口的纯 TS 逻辑保留本体，通过 Rust `bridge.rs` 字段对齐或 `src/core/` 薄适配器接入。
3. **重计算与强安全下沉 Rust**：XDR 解析与构造、FeeBump / Soroban 授权签名、密钥/助记词/SEP-0007/SEP-0053/QR、SVG 消毒与图标缓存、`redb` 持久化统一由 Rust 承接，不引入 `realm` 或 JS 版 `@stellar/stellar-sdk`。
4. **React Native → NSH 改写必须注明**：凡涉及 UI、导航、系统原生能力改写，在文件头注释注明 RN 原实现与 NSH 替代方案；平台暂无原生 API 的能力（如 Android `FLAG_SECURE` / iOS 防截屏）必须如实标注。

---

## 一、直接复用清单（`src/core/ref/`，0% 逻辑改写）

### `0.14.0` 已直搬（12 个 + `bytes.ts` 垫片）
- [x] `app/sessionLockState.ts` → `src/core/ref/sessionLockState.ts`
- [x] `features/home/formatHomeAmount.ts` → `src/core/ref/formatHomeAmount.ts`
- [x] `features/home/homeAssetFilters.ts` → `src/core/ref/homeAssetFilters.ts`
- [x] `capabilities/network/networkPreferences.ts` → `src/core/ref/networkPreferences.ts`
- [x] `capabilities/stellar/types.ts` → `src/core/ref/stellarTypes.ts`
- [x] `capabilities/stellar/classicAmounts.ts` → `src/core/ref/classicAmounts.ts`
- [x] `capabilities/balance/types.ts` → `src/core/ref/balanceTypes.ts`
- [x] `capabilities/balance/nativeBalanceBreakdown.ts` → `src/core/ref/nativeBalanceBreakdown.ts`
- [x] `capabilities/history/types.ts` → `src/core/ref/historyTypes.ts`
- [x] `capabilities/history/pathPaymentHistory.ts` → `src/core/ref/pathPaymentHistory.ts`
- [x] `capabilities/history/historyDisplayVisibility.ts` → `src/core/ref/historyDisplayVisibility.ts`
- [x] `capabilities/dapp-interaction/freighterSession.ts` → `src/core/ref/freighterSession.ts`（`@exodus/bytes` → `bytes.ts`）

### Batch 2（`0.15.0` 目标直搬 — 27 个）
- [x] `ui/formatDisplayAmount.ts` → `src/core/ref/formatDisplayAmount.ts`
- [x] `ui/formatPublicAddress.ts` → `src/core/ref/formatPublicAddress.ts`
- [x] `capabilities/assets/safePublicHttpsUrl.ts` → `src/core/ref/safePublicHttpsUrl.ts`
- [x] `capabilities/assets/walletAssetIdentity.ts` → `src/core/ref/walletAssetIdentity.ts`
- [x] `capabilities/network/transactionExplorer.ts` → `src/core/ref/transactionExplorer.ts`
- [x] `capabilities/balance/creditBalanceAvailability.ts` → `src/core/ref/creditBalanceAvailability.ts`
- [x] `features/home/assetDetails.ts` → `src/core/ref/assetDetails.ts`
- [x] `capabilities/claimable/predicate.ts` → `src/core/ref/claimablePredicate.ts`
- [x] `capabilities/claimable/claimableTiming.ts` → `src/core/ref/claimableTiming.ts`
- [x] `capabilities/claimable/records.ts` → `src/core/ref/claimableRecords.ts`
- [x] `capabilities/markets/types.ts` → `src/core/ref/marketsTypes.ts`
- [x] `capabilities/sdex/offerPolicy.ts` → `src/core/ref/offerPolicy.ts`
- [x] `features/markets/offerDisplayPrice.ts` → `src/core/ref/offerDisplayPrice.ts`
- [x] `capabilities/path-payment/types.ts` → `src/core/ref/pathPaymentTypes.ts`
- [x] `capabilities/path-payment/quotePolicy.ts` → `src/core/ref/quotePolicy.ts`
- [x] `features/swap/swapDisplay.ts` → `src/core/ref/swapDisplay.ts`
- [x] `capabilities/history/contractHistory.ts` → `src/core/ref/contractHistory.ts`
- [x] `features/activity/claimPredicateSummary.ts` → `src/core/ref/claimPredicateSummary.ts`
- [x] `features/activity/activityDate.ts` → `src/core/ref/activityDate.ts`
- [x] `features/activity/activityRowPresentation.ts` → `src/core/ref/activityRowPresentation.ts`
- [x] `features/activity/activityAssetVisibility.ts` → `src/core/ref/activityAssetVisibility.ts`
- [x] `features/activity/activityQuantityFilter.ts` → `src/core/ref/activityQuantityFilter.ts`
- [x] `capabilities/dapp-interaction/dappTransactionIntent.ts` → `src/core/ref/dappTransactionIntent.ts`
- [x] `capabilities/dapp-interaction/dappFeeBumpReview.ts` → `src/core/ref/dappFeeBumpReview.ts`
- [x] `capabilities/dapp-interaction/checkDappPaymentMemo.ts` → `src/core/ref/checkDappPaymentMemo.ts`
- [x] `features/onboarding/mnemonicBackupVerificationState.ts` → `src/core/ref/mnemonicBackupVerificationState.ts`
- [x] `features/featureError.ts` → `src/core/ref/featureError.ts`

### 后续备选直搬（纯策略/辅助）
- `features/activity/activityList.ts`、`activityLocalSwap.ts`
- `capabilities/account/{accountImportFormat,accountOrder,accountVisibility,isAccountReadOnly,newMnemonicLength,pendingMnemonicDraft,walletInvariants}.ts`
- `capabilities/application-security/{newPassphrasePolicy,securitySettings}.ts`
- `capabilities/assets/contractAssets.ts`
- `capabilities/contacts/{contacts,resolveLocalIdentity}.ts`
- `capabilities/preferences/{assetFavorites,generalPreferences}.ts`
- `capabilities/liquidity-pool/exitPolicy.ts`
- `capabilities/dapp-interaction/{externalDappUrl,dappRecentHistory,dappClassicCombination}.ts`
- `capabilities/dapp-catalog/{catalog,dappDetails}.ts`
- `features/markets/orderListQuery.ts`、`features/swap/swapHistory.ts`、`features/contacts/contactSections.ts`
- `locale/{locales,localization}.ts`

另已一并直搬至 `src/core/ref/`（共 29 个新增，合计 42 个含 `bytes.ts` 垫片）：
- [x] `capabilities/history/loadHistoryWindow.ts` → `src/core/ref/loadHistoryWindow.ts`
- [x] `features/activity/activityList.ts` → `src/core/ref/activityList.ts`
- [x] `capabilities/assets/contractAssets.ts` → `src/core/ref/contractAssets.ts`（`0.16.0` 直搬纯校验与格式化子集；存储与 RPC 下沉 Rust）
---

## 二、轻量适配复用清单（5%~20% 边界适配）

- Activity 详情与分页窗口：`capabilities/history/{claimableClawbackHistory,claimableEffects,classicControlHistory,failedHistory,maintenanceHistory,offerPoolHistory,trustSponsorshipHistory,loadHistoryPage,loadHistoryWindow,loadHistoryOperationDetails}.ts`
- Send / Swap / Trustline / Claimable 产品流：`features/send/*`、`features/swap/*ProductFlow.ts`、`features/trustlines/trustlineProductFlow.ts`、`capabilities/{payment,path-payment,trustline,claimable}/*`
- 交易对账与失效收敛：`capabilities/transaction/*`、`app/transaction/TransactionReconciliationCoordinator.ts`、`app/readModels/{LedgerReadInvalidationStore,startPostSubmitReadConvergence}.ts`
- dApp 审查与签名编排：`capabilities/dapp-interaction/{dappTransactionSigner,dappMessageSigner,dappAuthorizationSigner,dappAssetRequest,dappContractTracking,preflightClassicOrderCancellations,runDappClassicPreflight,signPreparedDappTransaction,curatedSessionLaunch}.ts`
- 账户生命周期 & 生物识别编排：`capabilities/account/*`、`capabilities/application-security/*`、`features/accounts/*`
- SEP-0007 收款请求流：`capabilities/request/*`、`features/request/*`、`app/requestDeepLinkRouting.ts`
- Markets 订单簿与缓存：`capabilities/markets/{createMarkets,orderCache}.ts`

---

## 三、下沉到 Rust 清单（不搬 TS）

### 已由 Rust 承接（~80 文件）
- `platform/persistence/*`（47 个 Realm 文件）→ `ext/fresnica-native/src/store.rs`（`redb`）+ `fresnica-client`
- `platform/fresnica/*`（8 个 RN NativeModule）→ `#nshm` `FresnicaBridge`
- 助记词 / BIP-39 / SEP-0053 / SEP-0007 / QR / Ed25519 → `fresnica-client` + `ext/fresnica-native/src/{bridge,ops,sep7,qr}.rs`
- dApp 图标安全下载与校验 → `ext/fresnica-native/src/ops.rs` + `redb`

### Batch 1（`0.15.0` 下沉项）
- [x] **R1**：升级 `inspect_external_xdr` 支持 `TransactionEnvelope::Tx` / `TxV0` / `TxFeeBump` 及逐条 `operationDetails`（含 Soroban `InvokeHostFunction` 合约 ID 与函数名）
- [x] **R2**：新增 `inspect_auth_entry_xdr`、`sign_auth_entry`、`sign_auth_entry_with_system_auth_key`，打通 Freighter/Soroban `SUBMIT_AUTH_ENTRY`
- [x] **R4**：扩展 `rust-client` `balance_state.rs`（`limit`、`is_authorized`、`is_authorized_to_maintain_liabilities`、`is_clawback_enabled`）与 `history_state.rs`（`successful`、`PathPaymentStrictReceive/Send`、`CreateClaimableBalance`、`ClaimClaimableBalance`、`Clawback`），同步 `bridge.rs` JSON 映射
- [x] **R5**（`0.17.0` 已实现）：`rust-client` `AssetCatalogEntry` 透传 `tomlInfo.image`，`bridge.rs` 复用严格 HTTPS + SVG 消毒 + `redb` 缓存管线提供 `get_cached_token_icon` / `fetch_token_icon`，`TokenAvatar` 与 `ManageAssetsScreen` 目录页已接入
- [x] **R3**（`0.16.0` 已实现）：Soroban SAC 合约代币只读模拟读取（`getNetwork` passphrase 校验 + `simulateTransaction` 无签名/无状态变更/无授权约束）与 `redb` `contract_assets` 持久化（上限 50）
- [x] **R6**（`0.17.0` 已实现）：`sep7.rs` 识别 `ManageSellOffer`/`ManageBuyOffer` 撤单与 `memoType`；`bridge.rs` 新增 `preflight_dapp_tx`（SEP-0029 Memo 需求 + 撤单在链核对）并接入 `DappSignSheet`；`ops.rs` LP 池快照补齐 `feeBp` / `totalTrustlines` / `lastModifiedLedger`
- [x] **R7**（`0.17.0` 已实现）：新增 `redb` `app_prefs` 表并暴露 `get_app_prefs` / `set_app_prefs`，`wallet.ts` 启动时自动从旧 `Storage` 单次迁移至 `redb` 并后续统一写入 `redb`

---

## 四、React Native → NSH 改写规范与清单

### 统一改写规则
- `StyleSheet.create` + `useThemedStyles` → 内联 `style={{ ... }}` 读取 `appTheme().colors`（无 `hairlineWidth`、无 `Text.numberOfLines`）
- `useState` / `useMemo` / `useEffect` → `signal` / `computed` / `effect` + `<If>` / `<Each>`（禁止在 `effect` 内写被追踪 signal）
- `Pressable` / `TouchableOpacity` → `View onPress` 或封装按钮组件
- `ScrollView` / `FlatList` → `<Scroll>` / `<List>`
- `@react-navigation/*` + `Modal` → `src/state/navigation.ts` + `BottomSheet`
- `react-native-svg` + `lucide-react-native` → `src/ui/icons.tsx`

### 平台系统能力改写与已知缺口
- `SecureDappWebView` + `freighterInjection` → `DappBrowserScreen` + `src/core/dappBridgeScript.ts`（已完成；注意 NSH Android `WebBox` 在 `onPageStarted` 执行 `evaluateJavascript`，需双注 + 按文档幂等）
- `RequestQrScannerView` → `nsh-scanner` + `FresnicaQr.decodeImageBase64`（已完成）
- `sessionAuthentication` → `nsh-biometrics` + `nsh-secure-storage`（已完成）
- `screenCaptureProtection` → **独立模块 `ext/nsh-privacy-shield`**：Android 端已通过 `nsh-privacy-shield.aar` (`activity.runOnUiThread`) 实现真实 `FLAG_SECURE`（默认开启，仅开发者模式允许关闭，已实测拦截系统截图）；注：NSH `Sheet` 使用独立 Android `Dialog` 窗口，现用该 Sheet 内挂载的 View 确认自身窗口受保护后再显示敏感正文；原生验收待完成；iOS/macOS/Windows/Linux 后端桩已预留
- `sensitiveClipboard` → **独立模块 `ext/nsh-privacy-shield`**：Android 13+ 已实现 `EXTRA_IS_SENSITIVE` 剪贴板敏感标记并接入助记词/私钥复制；其他平台回退普通剪贴板

### Batch 3（`0.15.0` UI 补齐项）
- [x] `OperationDetailsScreen`（以 `OperationDetailsSheet` 实现于 `src/screens/ActivityScreen.tsx`，接入原版 `transactionExplorerUrl` 与通讯录匹配）
- [x] 升级版 `ActivityFiltersSheet`（接入原版 `activityQuantityFilter.ts` 与 `activityAssetVisibility.ts`）
- [x] `ClaimableScreen`（`src/screens/ClaimableScreen.tsx` 已接入 Rust 透传的原始 `predicate` / `lastModifiedTime`，并由原版 `claimablePredicate.ts` / `claimableTiming.ts` / `claimPredicateSummary.ts` 驱动可用状态、时间与条件文案，未解锁或已过期自动禁用领取）
- [x] `ConnectedDappsScreen`（`ConnectedDappsPage` 已实现于 `src/screens/SettingsScreen.tsx`）
- [x] `PrivacySettingsScreen`（`PrivacySettingsPage` 已实现于 `src/screens/SettingsScreen.tsx`，含 `FLAG_SECURE` 诚实说明）
- [x] `TermsScreen`（`TermsPage` 已实现于 `src/screens/SettingsScreen.tsx`，含中英文非托管使用条款）
- [x] 升级版 `AddAssetSheet`（以三标签 `ManageAssetsScreen` 实现：`Catalog` 搜索筛选 / `Classic` 信任线与锚点发现 / `Soroban` `C...` 合约代币追踪、刷新与移除，首页同步展示合约代币余额卡片）
- [x] 升级版 `DappSignSheet`（R1 FeeBump/Soroban 详情 + R2 `SUBMIT_AUTH_ENTRY` 审批与签名）
- [x] 助记词抽词校验接入 `mnemonicBackupVerificationState.ts`（`0.16.0` 已将 `wallet.ts` 与 `HomeScreen.tsx` 备份校验弹窗切换为 3 位随机抽词状态机）

---

## 五、暂无法由应用层补齐的外部与发布缺口（诚实说明）

- **系统级防截屏/录屏**：Android 主窗口已由独立模块 `ext/nsh-privacy-shield` 实现真实 `FLAG_SECURE`（NSH `Dialog`/`Sheet` 独立窗口保护候选已实现，待 Android 系统截图验收）；iOS / macOS / Windows / Linux 后端待对应平台构建时补齐。
- **剪贴板敏感标记**：Android 13+ 已由 `ext/nsh-privacy-shield` 实现 `EXTRA_IS_SENSITIVE`；iOS / 桌面端待对应平台构建时补齐。
- **正式发布签名与多端验收**：当前 APK 为 debug keystore 签名，且仅在 Android 35 模拟器验证；正式替换原 React Native 版前仍需真机手测、Release keystore 签名与 iOS 构建验收。
- **未在线实测的外部协议路径**：已在线实测 Testnet Friendbot、真实转账、Blend dApp Freighter 连通及原生 XLM SAC 合约代币追踪；FeeBump / Soroban `SUBMIT_AUTH_ENTRY` 真实 dApp 签名与带时间锁 Claimable 领取目前由 Rust/TS 单测覆盖，待有对应测试网场景时补在线实测。

- **自动化单测迁移**：已通过 `src/core/ref/__tests__/jestShim.ts` 将 19 个可复用的原版 `ref-mobile` 纯 TS 单测文件（含官方 `path-payment-v1.json` 向量）原样迁入 `nsh test .` 运行。
- **手工验收与发布清单**：见 [`docs/MANUAL_TEST_CHECKLIST.md`](./MANUAL_TEST_CHECKLIST.md)。
