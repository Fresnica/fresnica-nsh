import type { AccountSignerRepository } from '../account/AccountSignerRepository';
import { isPendingMnemonicSigner } from '../account/pendingMnemonicDraft';
import type { FresnicaSdkPort } from '../ports/FresnicaSdkPort';

export type ReviewedTransactionBiometrics = Readonly<{
  hasExactEnrollment(envelopeJson: string, expectedSignerPublicKey: string): Promise<boolean>;
  signReviewedTransaction: (input: Parameters<FresnicaSdkPort['signWithSystemAuth']>[0], isCurrent?: () => boolean) => Promise<string>;
  signReviewedAuthorization?: (input: Parameters<NonNullable<FresnicaSdkPort['signReviewedAuthorizationWithStrictBiometrics']>>[0]) => Promise<string>;
}>;

export type WalletProtectionUpdateGate = Readonly<{
  runExclusive<T>(work: () => Promise<T>): Promise<T>;
}>;

// Whole transactions, detached authorizations and messages use different SDK methods,
// but share one device protection domain across network sessions.
// Keep its lease until the SDK settles, even if the owning screen retires.
export function createWholeTransactionProtectionGate() {
  let rotating = false;
  let signing = 0;
  let registering = false;
  let authenticating = false;

  async function sign<T>(work: () => Promise<T>): Promise<T> {
    if (rotating || registering) throw new Error('protection-busy');
    signing += 1;
    try {
      return await work();
    } finally {
      signing -= 1;
    }
  }

  async function authenticate<T>(work: () => Promise<T>): Promise<T> {
    if (authenticating) throw new Error('authentication-in-progress');
    authenticating = true;
    try {
      return await work();
    } finally {
      authenticating = false;
    }
  }

  return {
    async runExclusive<T>(work: () => Promise<T>): Promise<T> {
      if (rotating || registering || signing !== 0) throw new Error('protection-busy');
      rotating = true;
      try {
        return await work();
      } finally {
        rotating = false;
      }
    },
    bind(
      sdk: FresnicaSdkPort,
      repository: Pick<AccountSignerRepository, 'listSigners'>,
      // Supply only for a matched, verified biometric-only adapter; never use the old key-only query.
      strict?: ReviewedTransactionBiometrics,
    ): FresnicaSdkPort {
      const assertCurrentSigner = (input: Readonly<{ expectedSignerPublicKey: string; envelopeJson: string }>) => {
        if (
          !repository
            .listSigners()
            .some(
              signer =>
                signer.kind === 'protected-software' &&
                !isPendingMnemonicSigner(signer) &&
                signer.publicKey === input.expectedSignerPublicKey &&
                signer.envelopeJson === input.envelopeJson,
            )
        )
          throw new Error('signing-protection-changed');
      };
      type ProtectedInput = Readonly<{ expectedSignerPublicKey: string; envelopeJson: string }>;
      const guarded =
        <T extends ProtectedInput>(method: (value: T) => Promise<string>) =>
        (input: T) =>
          sign(async () => {
            assertCurrentSigner(input);
            const signed = await method.call(sdk, input);
            assertCurrentSigner(input);
            return signed;
          });
      // Share the device lease and exact-signer check, never the signed payload or SDK method.
      const biometric =
        <T extends ProtectedInput>(method: (input: T, isCurrent?: () => boolean) => Promise<string>) =>
        (input: T, isCurrent: () => boolean) =>
          authenticate(() =>
            sign(async () => {
              const check = () => {
                assertCurrentSigner(input);
                if (!isCurrent()) throw new Error('review-retired');
              };
              check();
              const enrolled = await strict?.hasExactEnrollment(input.envelopeJson, input.expectedSignerPublicKey);
              check();
              if (enrolled === false)
                throw Object.assign(new Error('system-auth-not-enrolled'), { code: 'system-auth-not-enrolled' });
              if (enrolled !== true) throw new Error('invalid-enrollment-response');
              const signed = await method(input, () => {
                check();
                return true;
              });
              check();
              return signed;
            }),
          );
      return new Proxy(sdk, {
        get(target, key) {
          // A timed-out restoration no longer owns the UI, but the native write
          // must still settle before another signature or protection update.
          if (key === 'registerSignerSystemAuth') {
            return async (input: Parameters<FresnicaSdkPort['registerSignerSystemAuth']>[0]) => {
              if (registering || signing !== 0) throw new Error('protection-busy');
              registering = true;
              try {
                return await target.registerSignerSystemAuth(input);
              } finally {
                registering = false;
              }
            };
          }
          if (key === 'signWithPassphrase') return guarded(target.signWithPassphrase);
          if (key === 'signMessageWithPassphrase') return guarded(target.signMessageWithPassphrase);
          if (key === 'signSorobanAuthorizationWithPassphrase') {
            const method = target.signSorobanAuthorizationWithPassphrase;
            return method && guarded(method);
          }
          if (key === 'signMessageWithSystemAuth') {
            return (input: Parameters<FresnicaSdkPort['signMessageWithSystemAuth']>[0]) =>
              authenticate(() => guarded(target.signMessageWithSystemAuth)(input));
          }
          if (key === 'signReviewedWithStrictBiometrics') return strict && biometric(strict.signReviewedTransaction);
          if (key === 'signReviewedAuthorizationWithStrictBiometrics') {
            return strict?.signReviewedAuthorization && biometric(strict.signReviewedAuthorization);
          }
          if (key === 'signWithSystemAuth') {
            return (input: Parameters<FresnicaSdkPort['signWithSystemAuth']>[0]) =>
              authenticate(() => guarded(target.signWithSystemAuth)(input));
          }
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
  };
}
