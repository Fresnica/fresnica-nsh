import { Picker, Text, View, signal } from "nsh";
import { t } from "../i18n";
import { ScannerView } from "nsh-scanner";
import { appTheme, decodeQrFromPickedFile } from "../state/wallet";
import { BottomSheet, FresnicaButton, hapticSuccess } from "./components";

export function QrScannerSheet(props: {
  open: boolean;
  title?: string;
  onClose: () => void;
  onDecoded: (raw: string) => void;
}) {
  const errMsg = signal<string | null>(null);
  const busy = signal(false);

  const handleClose = () => {
    errMsg.set(null);
    props.onClose();
  };

  const handlePickFromAlbum = async () => {
    errMsg.set(null);
    busy.set(true);
    try {
      const picked = await Picker.pickImages({ multiple: false, maxDimension: 1280 });
      if (!picked.length) return;
      const decoded = await decodeQrFromPickedFile(picked[0].file);
      hapticSuccess();
      props.onDecoded(decoded.raw);
      handleClose();
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <BottomSheet open={props.open} title={props.title ?? t("common.scanQr")} onClose={handleClose}>
      <View style={{ gap: 10 }}>
        <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
          Point camera at a Stellar G... address, web+stellar:pay? QR, or HTTPS dApp URL.
        </Text>
        <ScannerView
          active={props.open}
          formats={["qr_code"]}
          onScan={(e) => {
            const code = e.codes[0]?.rawValue?.trim();
            if (!code) return;
            hapticSuccess();
            props.onDecoded(code);
            handleClose();
          }}
          onError={(e) => {
            errMsg.set(t("common.scannerUnavailable", { code: e.code, message: e.message }));
          }}
          style={{ height: 240, borderRadius: 12 }}
        />
        <If when={errMsg()}>
          {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}
        </If>
        <FresnicaButton
          label={busy() ? t("common.decoding") : t("common.chooseAlbum")}
          variant="secondary"
          disabled={busy()}
          onPress={() => void handlePickFromAlbum()}
        />
      </View>
    </BottomSheet>
  );
}
