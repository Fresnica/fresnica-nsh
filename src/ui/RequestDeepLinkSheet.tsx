import { Text, View } from "nsh";
import { t } from "../i18n";
import { appTheme, walletDisplayName } from "../state/wallet";
import { chooseDeepLinkPayer, dismissDeepLinkRequest, pendingRequest, requestChoosing, requestSelection, retryDeepLinkRequest } from "../state/deepLink";
import { AccountAvatar, BottomSheet, FresnicaButton, FresnicaCard, GroupedCard, ListRow } from "./components";

function Detail(props:{label:string;value:string}){
  return <View style={{gap:4}}>
    <Text style={{fontSize:11,color:appTheme().colors.textSecondary}}>{props.label}</Text>
    <Text style={{fontSize:14,color:appTheme().colors.textPrimary}}>{props.value}</Text>
  </View>;
}

// Port of dd4227b7 RequestDeepLinkScreen: inspect payment, choose an eligible
// payer, then recheck and enter ordinary Send. No approval or signing here.
export function RequestDeepLinkSheet(){
  return <BottomSheet open={pendingRequest()!==null} title={t("request.deepLink.title")} onClose={dismissDeepLinkRequest}>
    <If when={pendingRequest()}>
      {(request)=><View style={{gap:12}}>
        <If when={requestSelection().kind==="blocked"}>
          <FresnicaCard gap={8}>
            <Text style={{fontSize:16,fontWeight:"700",color:appTheme().colors.textPrimary}}>{t("request.deepLink.blocked.title")}</Text>
            <Text style={{color:appTheme().colors.textSecondary}}>{(() => {const state=requestSelection();return state.kind==="blocked"?t(`request.deepLink.blocked.${state.reason}`):"";})()}</Text>
            <If when={(() => {const state=requestSelection();return state.kind==="blocked"&&["lookup-failed","account-ineligible","no-account"].includes(state.reason);})()}>
              <FresnicaButton label={t("request.payers.retry")} variant="secondary" onPress={retryDeepLinkRequest}/>
            </If>
          </FresnicaCard>
        </If>
        <If when={requestSelection().kind!=="blocked" ? request().capture.intent : undefined}>
          {(intent)=><FresnicaCard gap={10}>
            <Text style={{fontSize:16,fontWeight:"700",color:appTheme().colors.textPrimary}}>{t("request.deepLink.ready.title")}</Text>
            <Text style={{color:appTheme().colors.textSecondary}}>{t("request.deepLink.ready.body")}</Text>
            <Detail label={t("request.ingress.accepted.destination")} value={intent().destination}/>
            <Detail label={t("request.ingress.accepted.asset")} value={intent().asset??""}/>
            <Detail label={t("request.ingress.accepted.amount")} value={intent().amount??t("request.ingress.accepted.openAmount")}/>
            <If when={intent().memo}>
              <Detail label={t("request.memo")} value={intent().memo??""}/>
            </If>
            <If when={intent().message}>
              <Detail label={t("send.request.untrusted")} value={intent().message??""}/>
            </If>
            <If when={requestSelection().kind==="checking"}>
              <Text style={{color:appTheme().colors.textSecondary}}>{t("send.step.checkingBalance")}</Text>
            </If>
          </FresnicaCard>}
        </If>
        <If when={requestSelection().kind==="ready"}>
          <Text style={{fontSize:14,fontWeight:"600",color:appTheme().colors.textPrimary}}>{t("request.payers.title")}</Text>
          <Text style={{color:appTheme().colors.textSecondary}}>{t("request.payers.body")}</Text>
          <If when={(()=>{const s=requestSelection();return s.kind==="ready"&&s.incomplete;})()}>
            <Text style={{color:appTheme().colors.textSecondary}}>{t("request.payers.incomplete")}</Text>
          </If>
          <GroupedCard>
            <Each of={(()=>{const s=requestSelection();return s.kind==="ready"?s.payers:[];})()} key={w=>w.name+":"+w.address}>
              {(wallet)=><ListRow title={walletDisplayName(wallet())} subtitle={wallet().address}
                leading={<AccountAvatar address={wallet().address} size={32}/>}
                onPress={()=>{if(!requestChoosing())void chooseDeepLinkPayer(wallet());}}/>}
            </Each>
          </GroupedCard>
          <If when={requestChoosing()}><Text>{t("send.step.checkingBalance")}</Text></If>
        </If>
      </View>}
    </If>
  </BottomSheet>;
}
