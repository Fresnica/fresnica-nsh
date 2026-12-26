// Production wrapper over minimally-adapted upstream ref-mobile WatchOnlyConversionAction.tsx.
import { WatchOnlyConversionAction as RefWatchOnlyConversionAction } from "../../core/ref/features/accounts/WatchOnlyConversionAction";
import type { WatchOnlyConversion } from "../../core/ref/capabilities/account/watchOnlyConversion";
import { prepareConvertAccountToWatchOnly } from "../../state/wallet";
import type { WalletSummary } from "../../types";

export type WatchOnlyConversionActionProps = Readonly<{
  wallet: WalletSummary;
  active?: boolean;
  onConverted?: () => void;
}>;

export function WatchOnlyConversionAction(props: WatchOnlyConversionActionProps) {
  return (
    <RefWatchOnlyConversionAction
      active={props.active ?? true}
      prepare={(): WatchOnlyConversion => {
        const bound = prepareConvertAccountToWatchOnly(props.wallet);
        return async (input) => {
          await bound.execute({
            passcode: input.passphrase,
            backupAcknowledged: input.backupAcknowledged,
            signal: input.signal,
          });
        };
      }}
      onConverted={() => props.onConverted?.()}
    />
  );
}
