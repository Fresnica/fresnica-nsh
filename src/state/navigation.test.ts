import {expect,test} from "nsh/test";
import {activatePrimaryTab,activeTab,homeStack,activityStack,dappsStack,settingsStack,activeDappUrl,sendPrefillUri,selectedAssetIdentity,requestInitialScan,globalScannerOpen,selectedOperation,openFexShortcut,fexReturnTab,navigateToSend,resetAllStacks} from "./navigation";

test("tab switches retire the outgoing stack and transient data; explicit new route keeps its prefill",()=>{
  resetAllStacks();activeTab.set("home");
  homeStack.setRoutes(["home","send-form"]);
  sendPrefillUri.set("old");selectedAssetIdentity.set("asset");requestInitialScan.set(true);globalScannerOpen.set(true);
  activatePrimaryTab("settings",true);
  expect(homeStack.routes()).toEqual(["home"]);expect(sendPrefillUri()).toBe(null);expect(selectedAssetIdentity()).toBe(null);
  expect(requestInitialScan()).toBe(false);expect(globalScannerOpen()).toBe(false);
  settingsStack.setRoutes(["settings-home","security-settings"]);
  navigateToSend("new-explicit-intent");
  expect(activeTab()).toBe("home");expect(settingsStack.routes()).toEqual(["settings-home"]);
  expect(homeStack.routes()).toEqual(["home","send-form"]);expect(sendPrefillUri()).toBe("new-explicit-intent");
  activatePrimaryTab("home",true);expect(homeStack.routes()).toEqual(["home"]);expect(sendPrefillUri()).toBe(null);
  activatePrimaryTab("activity",true);activityStack.setRoutes(["activity","operation-details"]);
  openFexShortcut();expect(activeTab()).toBe("dapps");expect(activityStack.routes()).toEqual(["activity"]);
  expect(fexReturnTab()).toBe("activity");expect(activeDappUrl()).toBe("https://fex.fresnica.com/");
  activatePrimaryTab("activity");expect(dappsStack.routes()).toEqual(["dapps"]);expect(activeDappUrl()).toBe(null);
  expect(fexReturnTab()).toBe(null);expect(selectedOperation()).toBe(null);
  resetAllStacks();activeTab.set("home");
});
