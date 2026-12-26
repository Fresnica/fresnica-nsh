// Production wrapper over minimally-adapted upstream ref-mobile CopyAddressButton.tsx.
import { Clipboard, type TextStyle } from "nsh";
import {
  CopyAddressButton as RefCopyAddressButton,
  type CopyAddressKind,
  type CopyAddressStatus,
} from "../../core/ref/features/accounts/CopyAddressButton";

export type { CopyAddressKind, CopyAddressStatus };

export type CopyAddressButtonProps = Readonly<{
  address: string;
  copyPublicText?: (text: string) => Promise<void>;
  numberOfLines?: number;
  addressStyle?: TextStyle;
  fullHash?: boolean;
  kind?: CopyAddressKind;
  appearance?: "interface-flow";
  buttonOnly?: boolean;
  iconOnly?: boolean;
  label?: string;
  onStatusChange?: (status: CopyAddressStatus) => void;
}>;

export function CopyAddressButton(props: CopyAddressButtonProps) {
  return (
    <RefCopyAddressButton
      address={props.address}
      copyPublicText={props.copyPublicText ?? (async (text) => { await Clipboard.writeText(text); })}
      numberOfLines={props.numberOfLines}
      addressStyle={props.addressStyle}
      fullHash={props.fullHash}
      kind={props.kind}
      appearance={props.appearance}
      buttonOnly={props.buttonOnly}
      iconOnly={props.iconOnly}
      onStatusChange={props.onStatusChange}
    />
  );
}
