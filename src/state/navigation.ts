import { signal } from "nsh";
import { createNavStack } from "nsh/base";
import type { HistoryOperation, TabId, ParsedSep7Uri, WalletSummary } from "../types";

export type HomeRoute =
  | "home"
  | "add-account"
  | "send-form"
  | "swap"
  | "request"
  | "manage-assets"
  | "markets"
  | "account-details"
  | "asset-details"
  | "claimables";

export type ActivityRoute = "activity" | "operation-details";

export type DappRoute = "dapps" | "dapp-browser";

export type SettingsRoute =
  | "settings-home"
  | "accounts-settings"
  | "account-details"
  | "add-account"
  | "address-book"
  | "general-settings"
  | "advanced-settings"
  | "network-settings"
  | "security-settings"
  | "privacy-settings"
  | "connected-dapps"
  | "support"
  | "terms"
  | "about";

export const activeTab = signal<TabId>("home");
export const homeStack = createNavStack<HomeRoute>(["home"]);
export const activityStack = createNavStack<ActivityRoute>(["activity"]);
export const dappsStack = createNavStack<DappRoute>(["dapps"]);
export const settingsStack = createNavStack<SettingsRoute>(["settings-home"]);

export const sendPrefillUri = signal<string | null>(null);
export const acceptedRequestSendPrefill = signal<Readonly<{
  intent: ParsedSep7Uri; payer: Pick<WalletSummary,"name"|"address"|"network">;
  deadline: Readonly<{wall:number;mono:number}>; epoch:number;
}>|null>(null);
export const sendPrefillAsset = signal<string | null>(null);
export const swapPrefillAsset = signal<string | null>(null);
export const selectedAssetIdentity = signal<string | null>(null);
export const selectedOperation = signal<HistoryOperation | null>(null);
export const activeDappUrl = signal<string | null>(null);
export const globalScannerOpen = signal<boolean>(false);
export const actionsSheetOpen = signal<boolean>(false);
export const networkSheetOpen = signal<boolean>(false);
export const receiveSheetOpen = signal<boolean>(false);
export const addAssetSheetOpen = signal<boolean>(false);
export const swapSelectSourceMode = signal<boolean>(false);
export const requestInitialScan = signal<boolean>(false);
export const inspectedWalletName = signal<import("../core/accountManagement").WalletTarget | null>(null);
export const fexReturnTab = signal<TabId | null>(null);
export const FEX_ORIGIN = "https://fex.fresnica.com";
export const FEX_BROWSER_URL = "https://fex.fresnica.com/";

export function isOnRootRoute(tab: TabId): boolean {
  if (tab === "home") return homeStack.routes().length <= 1;
  if (tab === "activity") return activityStack.routes().length <= 1;
  if (tab === "dapps") return dappsStack.routes().length <= 1;
  if (tab === "settings") return settingsStack.routes().length <= 1;
  return true;
}

/** Original MainTabsNavigator popToTopOnBlur. Unmounting a tab alone is
 * insufficient: its stale route/draft must not be restored on next visit. */
function retireTabStack(tab:TabId){
  if(tab==="home"){
    homeStack.popToRoot();selectedAssetIdentity.set(null);sendPrefillUri.set(null);acceptedRequestSendPrefill.set(null);
    sendPrefillAsset.set(null);swapPrefillAsset.set(null);swapSelectSourceMode.set(false);requestInitialScan.set(false);
    receiveSheetOpen.set(false);addAssetSheetOpen.set(false);inspectedWalletName.set(null);
  }else if(tab==="activity"){
    activityStack.popToRoot();selectedOperation.set(null);
  }else if(tab==="dapps"){
    dappsStack.popToRoot();activeDappUrl.set(null);fexReturnTab.set(null);
  }else if(tab==="settings"){
    settingsStack.popToRoot();inspectedWalletName.set(null);
  }
  actionsSheetOpen.set(false);networkSheetOpen.set(false);globalScannerOpen.set(false);
}
export function activatePrimaryTab(tab:TabId,tabPress=false):void{
  const prior=activeTab();
  if(prior!==tab){retireTabStack(prior);retireTabStack(tab);activeTab.set(tab);}
  else if(tabPress)retireTabStack(tab);
}

export function resetAllStacks(): void {
  homeStack.popToRoot();
  activityStack.popToRoot();
  dappsStack.popToRoot();
  settingsStack.popToRoot();
  selectedAssetIdentity.set(null);
  selectedOperation.set(null);
  activeDappUrl.set(null);
  actionsSheetOpen.set(false);
  networkSheetOpen.set(false);
  receiveSheetOpen.set(false);
  addAssetSheetOpen.set(false);
  swapSelectSourceMode.set(false);
  requestInitialScan.set(false);
  acceptedRequestSendPrefill.set(null);
}

export function navigateToSend(prefill?: string): void {
  activatePrimaryTab("home");
  acceptedRequestSendPrefill.set(null);
  sendPrefillUri.set(prefill?.trim() || null);
  actionsSheetOpen.set(false);
  homeStack.setRoutes(["home", "send-form"]);
}

export function navigateToAcceptedRequest(intent:ParsedSep7Uri,payer:WalletSummary,
  deadline:Readonly<{wall:number;mono:number}>,epoch:number):void {
  activatePrimaryTab("home");
  sendPrefillAsset.set(null);
  sendPrefillUri.set(null);
  acceptedRequestSendPrefill.set(Object.freeze({
    intent:Object.freeze({...intent}),payer:Object.freeze({name:payer.name,address:payer.address,network:payer.network}),
    deadline:Object.freeze({...deadline}),epoch
  }));
  actionsSheetOpen.set(false);
  homeStack.setRoutes(["home","send-form"]);
}

export function openDappInBrowser(origin: string): void {
  activatePrimaryTab("dapps");
  fexReturnTab.set(null);
  activeDappUrl.set(origin.trim());
  actionsSheetOpen.set(false);
  dappsStack.setRoutes(["dapps", "dapp-browser"]);
}

export function openFexShortcut(): void {
  const cur = activeTab();
  activatePrimaryTab("dapps");
  fexReturnTab.set(cur === "dapps" ? null : cur);
  activeDappUrl.set(FEX_BROWSER_URL);
  actionsSheetOpen.set(false);
  dappsStack.setRoutes(["dapps", "dapp-browser"]);
}

export function openSettingsRoute(route: SettingsRoute): void {
  activatePrimaryTab("settings");
  actionsSheetOpen.set(false);
  settingsStack.setRoutes(["settings-home", route]);
}
