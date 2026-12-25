import { expect, test } from "nsh/test";
import type { WalletSummary, NetworkId } from "../types";
import { appendWalletOrder, chosenWallet, exactWallet, moveWalletOrder, orderedWallets, removeWalletDefault, walletIdentity } from "./accountManagement";

const account = (name: string, address: string, network: NetworkId = "mainnet", hidden = false): WalletSummary =>
  ({ name, address, network, hidden, protected: true, walletType: "mnemonic" });
const a = account("a", "GA"), b = account("b", "GB"), c = account("c", "GC"), hidden = account("hidden", "GH", "mainnet", true);

test("account order survives refresh, rename and app preferences roundtrip", () => {
  const order = moveWalletOrder([], [a,b,c], walletIdentity(b), -1);
  const renamed = {...b,label:"Different name"};
  expect(orderedWallets([c,a,renamed], JSON.parse(JSON.stringify(order))).map(w => w.name)).toEqual(["b","a","c"]);
  expect(walletIdentity(renamed)).toBe(walletIdentity(b));
});
test("inactive network order is preserved and new accounts append", () => {
  const order = [walletIdentity(a),"inactive",walletIdentity(b)];
  expect(moveWalletOrder(order,[a,b],walletIdentity(b),-1)).toEqual([walletIdentity(b),"inactive",walletIdentity(a)]);
  expect(appendWalletOrder(order,[a,b,c])).toEqual([...order,walletIdentity(c)]);
});
test("hidden, deleted, stale address and wrong-network account cannot become selected", () => {
  expect(chosenWallet([a,b,hidden],"mainnet",walletIdentity(hidden))).toEqual(a);
  expect(chosenWallet([b,hidden],"mainnet",walletIdentity(a))).toEqual(b);
  expect(chosenWallet([hidden],"mainnet")).toBe(null);
  expect(chosenWallet([a],"testnet",walletIdentity(a))).toBe(null);
  expect(chosenWallet([{...a,address:"NEW"},b],"mainnet",walletIdentity(a))).toEqual({...a,address:"NEW"});
});
test("exact hidden account management is independent of selected visible wallet", () => {
  expect(exactWallet([a,hidden],hidden,"mainnet")).toEqual(hidden);
  expect(exactWallet([a,hidden],{...hidden,address:"wrong"},"mainnet")).toBe(undefined);
  expect(exactWallet([a,hidden],hidden,"testnet")).toBe(undefined);
});
test("removing or hiding clears only the matching network defaults", () => {
  expect(removeWalletDefault({ mainnet:walletIdentity(a),testnet:walletIdentity(b) },walletIdentity(a))).toEqual({testnet:walletIdentity(b)});
  expect(removeWalletDefault({ mainnet:walletIdentity(a),testnet:walletIdentity(a) },walletIdentity(a))).toEqual({});
});
