import { cleanup, effect, Picker, Text, View, signal } from "nsh";
import { t } from "../i18n";
import { ScannerView } from "nsh-scanner";
import { appTheme, decodeQrFromPickedFile } from "../state/wallet";
import { BottomSheet, FresnicaButton, hapticSuccess } from "./components";

export function QrScannerSheet(props: {
  open: boolean;
  title?: string;
  sensitive?: boolean;
  onClose: () => void;
  onDecoded: (raw: string) => void;
}) {
  const errMsg = signal<string | null>(null);
  const busy = signal(false);
  let epoch = 0;
  let delivered = false;

  effect(() => {
    const open = props.open;
    epoch += 1;
    delivered = !open;
    busy.set(false);
    errMsg.set(null);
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
    props.onClose();
  };

  const handlePickFromAlbum = async () => {
    if (props.sensitive || busy() || !canDeliver(epoch)) return;
    const requestEpoch = ++epoch;
    errMsg.set(null);
    busy.set(true);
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
          onScan={(e) => {
            if (busy() || !canDeliver(epoch)) return;
            const codes = new Set(e.codes.map(code => code.rawValue?.trim()).filter(Boolean));
            if (codes.size !== 1) return;
            const raw = codes.values().next().value;
            if (raw && raw.length <= 4096) deliver(raw, epoch);
          }}
          onError={(e) => {
            if (canDeliver(epoch)) errMsg.set(t("common.scannerUnavailable", { code: e.code, message: props.sensitive ? "" : e.message }));
          }}
          style={{ height: 240, borderRadius: 12 }}
        />
        <If when={errMsg()}>
          {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}
        </If>
        <If when={!props.sensitive}>
          <FresnicaButton
            label={busy() ? t("common.decoding") : t("common.chooseAlbum")}
            variant="secondary"
            disabled={busy()}
            onPress={() => void handlePickFromAlbum()}
          />
        </If>
      </View>
    </BottomSheet>
  );
}
