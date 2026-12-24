import type {DappGrant,NetworkId,WalletSummary} from "../types";
export function exactDappGrant(grants:readonly DappGrant[],wallet:WalletSummary|null,network:NetworkId,origin:string):boolean {
  if(!wallet||wallet.hidden||wallet.network!==network)return false;
  let canonical:string;
  try{
    const url=new URL(origin.trim());
    if(url.protocol!=="https:"||url.username||url.password||url.pathname!=="/"||url.search||url.hash)return false;
    canonical=url.origin;
  }catch{return false;}
  return grants.some(grant=>grant.network===network&&grant.walletName===wallet.name&&
    grant.walletAddress===wallet.address&&grant.origin===canonical&&Array.isArray(grant.scopes)&&grant.scopes.includes("getPublicKey"));
}
