import { cleanup, effect, lifecycle, Picker, Text, View, signal } from "nsh";
import { Button } from "nsh/base";
import { t } from "../i18n";
import { Scanner, ScannerView, type CameraAccess } from "nsh-scanner";
import { appLocked, appTheme, decodeQrFromPickedFile, network, selectedWallet, walletSigningEpoch } from "../state/wallet";
import { AppIcon, BottomSheet, FresnicaButton, hapticLight, hapticSuccess, type AppIconName } from "./components";

export function QrScannerSheet(props: {
  open: boolean;
  title?: string;
  sensitive?: boolean;
  allowSensitiveGallery?: boolean;
  onClose: () => void;
  onDecoded: (raw: string) => void;
}) {
  const errMsg = signal<string | null>(null);
  const busy = signal(false);
  const canLight = signal(false);
  const torchOn = signal(false);
  const permission = signal<CameraAccess|"checking"|"error">("checking");
  const scope = () => JSON.stringify([network(),selectedWallet()?.name,selectedWallet()?.address,walletSigningEpoch()]);
  const galleryAllowed=()=>!props.sensitive||props.allowSensitiveGallery===true;
  const paused=signal(false);
  let ownerScope="";
  const live=()=>lifecycle()==="active"&&!appLocked()&&scope()===ownerScope;

  const resetCameraControls = () => {
    canLight.set(false);
    torchOn.set(false);
    paused.set(false);
  };
  let epoch = 0;
  let delivered = false;

  const owns = (requestEpoch:number) => requestEpoch===epoch && props.open && !delivered && scope()===ownerScope && !appLocked();
  const canDeliver = (requestEpoch:number) => owns(requestEpoch)&&live();
  const checkCamera = async (requestEpoch:number) => {
    if(!canDeliver(requestEpoch))return;
    permission.set("checking");
    errMsg.set(null);
    resetCameraControls();
    try{
      let result=Scanner.access();
      if(result==="notDetermined"||result==="denied")result=await Scanner.requestAccess();
      if(canDeliver(requestEpoch))permission.set(result);
    }catch{if(canDeliver(requestEpoch))permission.set("error");}
  };
  effect(() => {
    const open=props.open, currentScope=scope();
    const next=++epoch;
    ownerScope=currentScope;
    delivered=!open;
    queueMicrotask(()=>{
      if(next!==epoch)return;
      busy.set(false);errMsg.set(null);resetCameraControls();permission.set("checking");
      if(open)void checkCamera(next);
    });
  });
  cleanup(() => { epoch += 1; delivered = true; });
  // Raw camera/gallery payloads never cross a lock, background, account or
  // network change. Native permission provenance remains a device gate.
  effect(()=>{
    const state=lifecycle(),locked=appLocked();
    if((state==="background"||locked)&&props.open){
      const retired=++epoch;delivered=true;
      queueMicrotask(()=>{if(retired===epoch){resetCameraControls();busy.set(false);}});
    }
  });

  const deliver = (raw: string, requestEpoch: number) => {
    if (!raw || raw.length>4096 || !canDeliver(requestEpoch)) return;
    delivered = true;
    hapticSuccess();
    try {
      props.onDecoded(raw);
    } finally {
      handleClose();
    }
  };

  const handleClose = () => {
    epoch += 1;
    delivered = true;
    busy.set(false);
    errMsg.set(null);
    resetCameraControls();
    props.onClose();
  };

  const handlePickFromAlbum = async () => {
    if (!galleryAllowed() || busy() || !canDeliver(epoch)) return;
    const requestEpoch = ++epoch;
    errMsg.set(null);
    busy.set(true);
    resetCameraControls();
    try {
      const picked = await Picker.pickImages({ multiple: false, maxDimension: 1280 });
      if (!picked.length || !canDeliver(requestEpoch)) return;
      const file=picked[0].file;
      if(file.size>8*1024*1024)throw new Error(t("request.ingress.platformError.photo"));
      const decoded = await decodeQrFromPickedFile(file);
      deliver(decoded.raw, requestEpoch);
    } catch (err) {
      if (canDeliver(requestEpoch)) errMsg.set(t("request.ingress.platformError.photo"));
    } finally {
      if (canDeliver(requestEpoch)) busy.set(false);
    }
  };

  return (
    <BottomSheet sensitive={props.sensitive} open={props.open} title={props.title ?? t("common.scanQr")} onClose={handleClose}>
      <View style={{ gap: 10 }}>
        <If when={permission()==="granted"} else={
          <View style={{height:240,alignItems:"center",justifyContent:"center",gap:12}}>
            <Text>{t(permission()==="checking"?"request.ingress.permission.checking":permission()==="unavailable"?"request.ingress.permission.unavailable.title":"request.ingress.permission.denied.title")}</Text>
            <If when={permission()!=="checking"}>
              <FresnicaButton label={t("request.ingress.retry")} variant="secondary" compact={true} onPress={()=>void checkCamera(epoch)}/>
            </If>
          </View>
        }>
        <ScannerView
          active={props.open && !busy() && live()}
          paused={paused()}
          formats={["qr_code"]}
          torch={props.open && !busy() && canLight() && torchOn()}
          onReady={({ torch }) => {
            if (!busy() && canDeliver(epoch)) {
              canLight.set(torch);
              if (!torch) torchOn.set(false);
            }
          }}
          onScan={(e) => {
            if (busy() || !canDeliver(epoch)) return;
            const codes = new Set(e.codes.map(code => code.rawValue?.trim()).filter(Boolean));
            if (codes.size !== 1) return;
            const raw = codes.values().next().value;
            if (raw && raw.length <= 4096) paused.set(true);
          }}
          onPaused={(e)=>{
            if(!paused()||busy()||!canDeliver(epoch))return;
            const codes=new Set(e.codes.map(code=>code.rawValue?.trim()).filter(Boolean));
            const raw=codes.size===1?codes.values().next().value:undefined;
            if(raw&&raw.length<=4096)deliver(raw,epoch);else paused.set(false);
          }}
          onError={() => {
            resetCameraControls();
            if (canDeliver(epoch)) errMsg.set(t("contacts.scan.cameraError"));
          }}
          style={{ height: 240, borderRadius: 12 }}
        />
        </If>
        <If when={errMsg()}>
          {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}
        </If>
        <If when={canLight() || galleryAllowed()}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <If when={canLight()} else={<View />}>
              <ScannerFooterButton
                label={t(torchOn() ? "request.ingress.scan.torchOff" : "request.ingress.scan.torchOn")}
                icon="flashlight"
                pressed={torchOn()}
                onPress={() => {
                  if (canLight() && !busy() && canDeliver(epoch)) torchOn.set(!torchOn());
                }}
              />
            </If>
            <If when={galleryAllowed()}>
              <ScannerFooterButton
                label={busy() ? t("common.decoding") : t("common.chooseAlbum")}
                icon="image"
                disabled={busy()||permission()==="checking"}
                onPress={() => void handlePickFromAlbum()}
              />
            </If>
          </View>
        </If>
      </View>
    </BottomSheet>
  );
}


function ScannerFooterButton(props: {
  label: string;
  icon: AppIconName;
  disabled?: boolean;
  pressed?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      accessibilityLabel={props.label}
      accessibilityState={{ pressed: props.pressed }}
      disabled={props.disabled}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      style={{
        width: 48,
        height: 48,
        borderRadius: 24,
        borderWidth: 1,
        borderColor: props.pressed ? appTheme().colors.actionPrimary : appTheme().colors.border,
        alignItems: "center",
        justifyContent: "center",
        opacity: props.disabled ? 0.5 : 1,
      }}
    >
      <AppIcon name={props.icon} size={20} color={props.pressed ? appTheme().colors.actionPrimary : appTheme().colors.textPrimary} />
    </Button>
  );
}
