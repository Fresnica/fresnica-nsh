import { signal } from "nsh";

export type LocaleId = "en" | "zh";

export const locale = signal<LocaleId>("en");

const DICT = {
  en: {
    "tab.home": "Home",
    "tab.activity": "Activity",
    "tab.dapps": "dApps",
    "tab.settings": "Settings",
    "network.testnet": "Testnet",
    "network.mainnet": "Mainnet · Read-only",
    "home.nativeBalance": "Native XLM balance",
    "home.notLoaded": "Not loaded",
    "home.unfunded": "Account unfunded on ledger",
    "home.refresh": "Refresh",
    "home.send": "Send / Trade",
    "home.receive": "Receive QR",
    "home.details": "Account Details",
    "home.friendbot": "Fund via Friendbot",
    "home.tokens": "Tokens",
    "home.offers": "Open Offers",
    "home.addWallet": "Add Wallet",
    "settings.networkAppearance": "Network & Appearance",
    "settings.addressBook": "Address Book (fresnica-client)",
    "settings.coreRuntime": "Native Rust Core & Runtime",
    "settings.darkTheme": "Dark Appearance (Interface Flow 1.1)",
    "settings.discreet": "Discreet Balances",
    "settings.fiatCurrency": "Fiat Display Currency",
    "home.fiatUnavailable": "Fiat quote unavailable",
  },
  zh: {
    "tab.home": "钱包",
    "tab.activity": "动态",
    "tab.dapps": "dApps",
    "tab.settings": "设置",
    "network.testnet": "测试网 Testnet",
    "network.mainnet": "主网 · 只读锁定",
    "home.nativeBalance": "XLM 原生余额",
    "home.notLoaded": "尚未同步",
    "home.unfunded": "账本尚未激活",
    "home.refresh": "刷新",
    "home.send": "转账 / 交易",
    "home.receive": "收款码",
    "home.details": "账户详情",
    "home.friendbot": "Friendbot 领水",
    "home.tokens": "资产",
    "home.offers": "当前挂单",
    "home.addWallet": "添加钱包",
    "settings.networkAppearance": "网络与外观",
    "settings.addressBook": "地址簿 (fresnica-client)",
    "settings.coreRuntime": "Rust 核心与运行时",
    "settings.darkTheme": "深色外观 (Interface Flow 1.1)",
    "settings.discreet": "隐藏余额",
    "settings.fiatCurrency": "法币计价单位",
    "home.fiatUnavailable": "法币汇率暂不可用",
  },
} as const;

export type I18nKey = keyof typeof DICT.en;

export function t(key: I18nKey): string {
  return DICT[locale()][key] ?? DICT.en[key];
}
