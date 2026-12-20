# Fresnica NSH Agent Rules

## 沟通原则（最高优先级）
- **回答简洁有力、直奔重点、不啰嗦。** 结论先行，少铺垫、少免责套话。
- **涉及功能删减、简化、取舍或架构偏离原版时，必须先请示用户确认，禁止擅自静默降级。**

## 复刻四铁律（详见 `docs/PORTING_RULES.md`）
1. **直接复用优先（0% 逻辑改写）**：纯 TS 规则、状态机、翻译包原样迁入 `src/core/ref/`。
2. **轻量适配次之**：依赖外部接口的逻辑保留本体，通过 Rust `bridge.rs` 字段对齐或薄适配器接入。
3. **重计算与强安全下沉 Rust**：密钥、加密、XDR、Soroban、QR、`redb` 统一由 Rust 承接。
4. **RN → NSH 改写与缺口如实标注**：系统原生缺口优先评估独立 NSH 原生模块（如 `ext/nsh-privacy-shield`），而非长期空等上游；暂时做不到的平台项必须如实说明。

## 严格对齐标准
- **行为、功能、外观、多语言（`en` / `zh` / `zh-TW` 全量原版词库）**全部以 `/opt/fresnica/ref-mobile` 为基准，禁止硬编码英文混杂。
- **严禁触碰** `/opt/fresnica/work/nsh-poc-20261214` 与 `/opt/fresnica/fresnica-nsh`。

## 验证底线
- 每次合入 `main` 前必须通过：`nsh check .`、`nsh test .`、双 ABI APK（`arm64-v8a,x86_64`）+ `apksigner verify`、Android 35 E2E（`fatals=0`）及关键新页面截图目测。
