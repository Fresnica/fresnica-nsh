# Fresnica NSH 手工测试与发布前验收清单

> 对应版本：`0.20.0`（build `21`）
> 自动化基线：`scripts/check_i18n.py` 0 违规、`nsh check .` 0 错误、`nsh test .` 270/270 通过（Rust + `App.test.tsx` + 19 个原版 `ref-mobile` 纯 TS 单测）、Android 35 模拟器 E2E 全绿（`fatals=0`，含 `zh`/`zh-TW` 12 页零英文泄漏与重启持久化）。
> 本文档仅列出模拟器/无头测试无法完全替代的**真机手测、实网复杂协议场景与发布门槛**。

---

## A. Android 真机基础与视觉验收（`arm64-v8a`）

- [ ] **安装与冷启动**：安装 `.nsh/out/Fresnica.apk`，冷启动无白屏/闪退，启动耗时正常。
- [ ] **深浅色与中英文切换**：`Settings -> General` 切换 Light / Dark 与 English / 简体中文，逐页确认文字无截断、对比度正常。
- [ ] **小屏/大字体与安全区**：系统字体调大后检查 Home、Send、Activity Filters、Actions Sheet 底部安全区与滚动手感，无重叠遮挡。
- [ ] **后台隐私遮罩与自动锁屏**：开启 `App Lock`，切后台立即显示隐私遮罩；超过宽限期切回弹出解锁页，错误密码拒绝、正确密码恢复原页面。
- [ ] **助记词 3 位动态抽词**：新建钱包后点击 `Verify backup`，确认随机弹出 3 个不同词位（如 `#2` / `#7` / `#11`）；输错提示不匹配，输对后横幅消失。

## B. 真机硬件能力

- [ ] **生物识别录入与重保护保留**：在 `Account Details -> Biometric Signing` 录入指纹/面容；执行 `Change Passcode` 后确认生物识别仍保持已录入状态。
- [ ] **生物识别签名交易**：开启生物识别签名开关，在 Testnet 上用指纹/面容完成一笔小额 Send 或 Trustline 签名提交。
- [ ] **实时扫码 QR（`nsh-scanner`）**：从 Actions Sheet 与 Send 页打开相机扫描 Stellar 地址和 SEP-0007 URI，确认权限弹窗、对焦识别与预填正确，关闭无泄漏。
- [ ] **相册图片解码 QR（`FresnicaQr`）**：在统一扫码面板选择相册中的收款二维码图片，确认成功解析地址/金额。

## C. 链上与 dApp 实网复杂协议验收

> **dApp 签名发布阻断（NSH 0.10.1）**：WebView 消息只交付 `data`，Android 原生桥不提供受信的调用帧来源或主帧标记。当前 URL 与页面侧检查不能替代来源证明。签名结果已在应用侧绑定审核、会话、页面和当前账户，并在导航、断开、锁定或退出时废弃；这不能证明原生接收/回传端已按文档隔离。正式验收前，原生桥仍需提供可信主帧、HTTPS 来源和文档标识，并把回复绑定到同一文档。不要把现有设备烟测或本地模拟测试当作该发布关卡通过。

- [ ] **dApp 签名取消与恢复（隔离测试网）**：准备一项待确认签名，取消，或在认证中断开连接、切换页面/账户、锁定 App；旧审核和签名结果不得复活，后续请求仍须重新审核。

- [ ] **网络切换与自定义 Horizon 节点**：开启 `Developer Mode`，切换 Mainnet / Testnet，新增/测速/删除自定义 Horizon HTTPS 节点；确认 Classic 账户跨网共享且关闭 `Developer Mode` 后自动回到 Mainnet。
- [ ] **Blend / dApp 真实签名流**：
  - 打开 `dApps -> Blend`（测试网），通过 `Varial` 连接钱包，确认权限授权记录写入 `redb`。
  - 触发真实交易签名（重点核对 FeeBump 的 `Outer max fee` / `Inner fee` / `Fee Payer` 展示）。
  - 触发无 Memo 转入需 Memo 账户（SEP-0029）时确认 `DappSignSheet` 显示黄色提醒。
  - 触发 Classic 挂单撤单交易时确认显示 `Cancel preflight: X/Y live`。
  - 触发 Soroban `SUBMIT_AUTH_ENTRY` 签名，确认合约 ID/函数名/过期 ledger 展示准确、签后回执正确。
- [ ] **Soroban SAC 合约代币全生命周期**：在 `Manage Assets -> Soroban` 输入真实 `C...` 合约 ID（如原生 XLM SAC 或测试 USDC），确认元数据与余额准确；发一笔转账后点击 `Refresh` 更新余额，再测试 `Remove` 移除与重启持久化。
- [ ] **带时间锁 Claimable Balance**：准备一笔含 `abs_before` 或 `not(abs_before)` predicate 的测试网待领取余额，确认状态显示（`Available` / `Locked` / `Expired`）与条件文案准确，未解锁/已过期时禁用签名按钮，可领取时正常提交。
- [ ] **远程 Token 图标与隐私开关（R5）**：在 `Manage Assets -> Catalog` 加载目录，确认支持 `tomlInfo.image` 的资产能加载并缓存图标；在 `Privacy` 关闭 `Remote dApp icons` 后确认不再发起远程拉取并平滑回退为字母头像。

## D. 发布前硬门槛（不可跳过）

- [ ] **正式签名（Release Keystore）**：将当前 debug keystore 替换为正式 `--keystore` 签名并重新执行 `apksigner verify`。
- [ ] **iOS 构建与真机/TestFlight 验证**：在 macOS 环境下构建 iOS 包，回归 WebView 注入、生物识别、相机扫码、后台遮罩与 Safe Area。
- [ ] **升级兼容验证**：确认从旧版 `Storage` 偏好迁移至 `redb` `app_prefs` 表时，语言、主题、账户选择、自定义节点与已授权 dApp 不丢失。

## E. TODO 与已知 NSH `0.10.1` 平台缺口

- [ ] **TODO — 向 `@creit.tech/stellar-wallets-kit` 提交 `FresnicaModule` PR**：基于 `window.fresnica`（`isFresnica: true`）与 `window.stellar.wallet === "fresnica"` 探测提交官方支持。
- [ ] **TODO — WalletConnect v2 外部 dApp 真机配对验收**：使用桌面浏览器 Stellar 测试 dApp 扫描/粘贴 `wc:` URI，确认提案、防盲签风险提示、`stellar_signXDR` 回传与断开会话。
- [ ] **TODO — 系统级 Deeplink 真机拉起验收**：通过 `adb shell am start -a android.intent.action.VIEW -d "web+stellar:pay?..."` 与 `wc:` / `fresnica://` 验证冷启动、后台唤醒与锁屏暂存解锁后投递。
- [ ] **dApp 扫码授权**：扫描受控测试站点的 HTTPS 链接只打开网页；取消访问请求不保存，允许一次仅当前会话有效，明确选择持续授权后才出现对应账户/网络记录。
- [ ] **Android 系统截图验收（仅用合成测试数据）**：普通页关闭全局保护后允许截图；恢复资料弹窗和签名口令弹窗仍须受保护；关闭弹窗后普通页恢复。重新打开弹窗、取消、旋转和回前台时均不得先露出敏感正文。不将模拟器宿主截图算作 Android 系统截图。
- **系统级防截屏/录屏**：Android 主窗口已由独立模块 `ext/nsh-privacy-shield` 实现真实 `FLAG_SECURE`（需真机确认录屏/任务切换缩略图行为）；iOS / 桌面端后端待对应平台构建时补齐。
- **剪贴板敏感标记**：Android 13+ 已由 `ext/nsh-privacy-shield` 实现 `EXTRA_IS_SENSITIVE`（需真机确认 Gboard/系统剪贴板弹窗隐藏明文）；其他平台待补齐。
