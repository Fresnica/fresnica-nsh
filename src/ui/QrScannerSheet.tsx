import { cleanup, effect, Picker, Text, View, signal } from "nsh";
import { Button } from "nsh/base";
import { t } from "../i18n";
import { ScannerView } from "nsh-scanner";
import { appTheme, decodeQrFromPickedFile } from "../state/wallet";
import { AppIcon, BottomSheet, hapticLight, hapticSuccess, type AppIconName } from "./components";

export function QrScannerSheet(props: {
  open: boolean;
  title?: string;
  sensitive?: boolean;
  onClose: () => void;
  onDecoded: (raw: string) => void;
}) {
  const errMsg = signal<string | null>(null);
  const busy = signal(false);
  const canLight = signal(false);
  const torchOn = signal(false);

  const resetCameraControls = () => {
    canLight.set(false);
    torchOn.set(false);
  };
  let epoch = 0;
  let delivered = false;

  effect(() => {
    const open = props.open;
    epoch += 1;
    delivered = !open;
    busy.set(false);
    errMsg.set(null);
    resetCameraControls();
  });
  cleanup(() => { epoch += 1; delivered = true; });

  const canDeliver = (requestEpoch: number) =>
    requestEpoch === epoch && props.open && !delivered;

  const deliver = (raw: string, requestEpoch: number) => {
    if (!raw || !canDeliver(requestEpoch)) return;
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
    if (props.sensitive || busy() || !canDeliver(epoch)) return;
    const requestEpoch = ++epoch;
    errMsg.set(null);
    busy.set(true);
    resetCameraControls();
    try {
      const picked = await Picker.pickImages({ multiple: false, maxDimension: 1280 });
      if (!picked.length || !canDeliver(requestEpoch)) return;
      const decoded = await decodeQrFromPickedFile(picked[0].file);
      deliver(decoded.raw, requestEpoch);
    } catch (err) {
      if (canDeliver(requestEpoch)) errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (canDeliver(requestEpoch)) busy.set(false);
    }
  };

  return (
    <BottomSheet sensitive={props.sensitive} open={props.open} title={props.title ?? t("common.scanQr")} onClose={handleClose}>
      <View style={{ gap: 10 }}>
        <ScannerView
          active={props.open && !busy()}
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
            if (raw && raw.length <= 4096) deliver(raw, epoch);
          }}
          onError={(e) => {
            resetCameraControls();
            if (canDeliver(epoch)) errMsg.set(t("common.scannerUnavailable", { code: e.code, message: props.sensitive ? "" : e.message }));
          }}
          style={{ height: 240, borderRadius: 12 }}
        />
        <If when={errMsg()}>
          {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}
        </If>
        <If when={canLight() || !props.sensitive}>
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
            <If when={!props.sensitive}>
              <ScannerFooterButton
                label={busy() ? t("common.decoding") : t("common.chooseAlbum")}
                icon="image"
                disabled={busy()}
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
