// Full original App mount, only the explicit Horizon node probe replaced
// through the existing headless-only wallet boundary. Native selection remains real.
import {installHeadlessNetworkProbe} from '../../state/wallet';
import '../../../App';
installHeadlessNetworkProbe(async(net,endpoint)=>{
  if(net!=='testnet'||endpoint!=='https://horizon-testnet.stellar.org')throw new Error('fixture probe scope mismatch');
  console.log('Exact synthetic testnet node probe invoked');
  return JSON.stringify({network:net,endpoint,status:'reachable',latencyMs:1,checkedAt:Date.now(),networkPassphrase:'Test SDF Network ; September 2015'});
});
