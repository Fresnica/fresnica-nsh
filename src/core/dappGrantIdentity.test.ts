import {expect,test} from "nsh/test";
import {exactDappGrant} from "./dappGrantIdentity";
import type {DappGrant,WalletSummary} from "../types";
const address="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const wallet:WalletSummary={name:"fixture",address,network:"mainnet",protected:true,walletType:"mnemonic"};
const grant:DappGrant={network:"mainnet",walletName:wallet.name,walletAddress:address,origin:"https://app.example",scopes:["getPublicKey"],grantedAt:1};
test("dApp remembered grant exact network, address, scope and canonical HTTPS origin; legacy name-only no authority",()=>{
 expect(exactDappGrant([grant],wallet,"mainnet","https://APP.example:443/")).toBe(true);
 expect(exactDappGrant([{...grant,walletAddress:undefined}],wallet,"mainnet","https://app.example")).toBe(false);
 expect(exactDappGrant([grant],{...wallet,address:"GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY"},"mainnet","https://app.example")).toBe(false);
 expect(exactDappGrant([grant],{...wallet,hidden:true},"mainnet","https://app.example")).toBe(false);
 expect(exactDappGrant([grant],{...wallet,network:"testnet"},"testnet","https://app.example")).toBe(false);
 expect(exactDappGrant([{...grant,scopes:["signTransaction"]}],wallet,"mainnet","https://app.example")).toBe(false);
 for(const origin of ["http://app.example","https://app.example:444","https://app.example/path","https://app.example?account=1","https://app.example#other","https://u@app.example","https://app.example.evil.test"])expect(exactDappGrant([grant],wallet,"mainnet",origin)).toBe(false);
});
