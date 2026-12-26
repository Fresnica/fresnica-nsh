# Batch 1 Round 10 增补记录（样式最小适配 S13/S14/S17 与 53 案 UI 测试映射）

本文件为 `Planner-B1-B2-1899493-v2` 执行增补，**不修改历史报告 `Fresnica-NSH-Batch-1-70e9f2f.md`**。
未改动受保护的签名、凭据、撤销或互斥机制。

## 一、3 份旧 `RN_HOST_ONLY` 样式转为 `ADAPTED`（仅改 3 行 import，正文 100% 保留）
`src/ui/refHostAdapter.ts` 已补齐 `Platform.select`（基于 `platform.os`）、`StyleSheet.absoluteFill` 与 `textAlignVertical` 类型：
- **S13** `src/core/ref/features/security/RecoveryManagement/styles.ts`：已实接 `AccountDetailsScreen.tsx`（揭示弹窗 `warningCard`/`body`/`material`/`error`）与 `SettingsScreen.tsx`（改口令错误 `error`）。
- **S14** `src/core/ref/features/security/SecuritySettingsScreen.styles.ts`：已实接 `SettingsScreen.tsx` `SecuritySettingsPage`（`error`）。
- **S17** `src/core/ref/features/security/SessionUnlockScreen/styles.ts`：已实接 `src/ui/SessionUnlockScreen.tsx`（`lockStyles.root/content/hero/title/subtitle/actions/action/actionFeedback/actionLabel`、`createLockColors`、`unlockStyles.modalContent`）。
- 浅/深色验证：`src/core/batch1StyleParity.test.ts` 通过；L5 物理设备视觉与 `FLAG_SECURE` 验收仍为 **`PENDING_HARDWARE`**。

## 二、原版 4 套未计入 119 案的 UI 测试逐案映射（共 53 案）

### 1. `ChangePassphraseScreen.test.ts`（5 案）
- 仅内联新口令字段、关闭验证不改状态：`App.test.tsx` #18 + `AuditRound4Rotation.test.ts`
- 改口令保留/重置流程（2 案 `false`/`true`）：`AuditRound5RotationOutcome.test.ts` + `credentialRotationParity.test.ts`
- 旧口令错误保留三栏输入并原地重试：`AuditRound5RotationOutcome.test.ts`（待补专项输入保留 UI 断言）
- 非旧口令错误清除输入：待补专项 UI 断言

### 2. `RecoveryMaterialScreen.test.ts`（12 案）
- 无内联密码/明文、取消先清口令：`App.test.tsx` #4 + `AccountDetailsScreen.tsx`
- 账户/签名者/信封变更退役（3 案）：`AuditRound8LateReveal.test.ts`
- 签名者移除需重新触发 Reveal：`AuditRound8RecoveryUI.test.ts`
- 60s 截止销毁瞬态输出：`AccountDetailsScreen.tsx`（`revealDeadline`/`revealMonotonicDeadline`；待补 fake-timer 专项断言）
- 验密失败留在弹窗且需重新输入：`App.test.tsx` #19 / `AccountDetailsScreen.tsx`
- 无法重读签名者清口令并报错：`AuditRound8LateReveal.test.ts`
- 同弹窗关闭退役在途请求：`AuditRound8LateReveal.test.ts`
- `unmount` / `background` 丢弃迟到结果（2 案）：`AuditRound8LateReveal.test.ts`
- `inactive`/`background` 立即清明文与剪贴板：`AccountDetailsScreen.tsx` + `App.test.tsx` #20

### 3. `SecuritySettingsScreen.test.ts`（13 案）
- 超时与关闭生物解锁即时生效：`AuditRound7PreferenceOwnership.test.ts` + `AuditRound7PreferenceUI.test.ts` + `securityPreferencesParity.test.ts`
- 退后台中止在途编辑：`AuditRound7DisableUI.test.ts`
- Android / iOS 防截屏关闭需显式确认（2 案）：`AuditRound3Flag.py`（Android 确认态）；iOS 为平台限定待真机
- iOS 录屏保护文案（DevMode `false`/`true` 2 案）：平台限定待真机（`privacy.screenCaptureUnsupported`）
- 回执不可用保留 On 并允许直接撤销：`AuditRound7DisableUI.test.ts`
- 签名不可用时允许显式重新登记：`AuditReRegisterIndependent.test.ts`
- 其余 5 案（`it.each`/组合展开）：部分覆盖于 `securityParity.test.ts` 与 `AuditRound6HandoffMatrix.test.ts`，完整 UI 逐案断言仍待后续补充。

### 4. `SessionUnlockScreen.test.ts`（23 案）
- 装饰性原生模糊与安全区布局（2 案）：NSH 使用不透明 `lockGlass` 降级，视觉待 L5 真机
- 进入活跃锁屏自动请求一次生物识别不重复：`App.test.tsx` #13 + `AuditRound8Mutex.test.ts`
- 不可用/未配置转口令且消费前验密：`SessionUnlockScreen.tsx`（`shouldOfferWalletPassphrase`）
- 关闭自动口令弹层停留锁屏：`SessionUnlockScreen.tsx`（`closePassphrase`）
- 非活跃推迟自动检查、后台迟到不弹：`SessionUnlockScreen.tsx`（`epoch` + `lifecycle`）
- 错误口令停留弹层并区别提示：`App.test.tsx` #13
- 锁定/不可用/取消/重试（`it.each` 多案）：部分覆盖于 `securityParity.test.ts`，iOS 原生 lockout 专属 2 案为 **`PENDING_HARDWARE`**（NSH 无模拟）。

## 三、未宣称完成项
- **Batch 1 L5 物理设备验收**：仍为 **`PENDING_HARDWARE`**（原记录 14 项待验 + 3 份样式转适配待真机复核）。
