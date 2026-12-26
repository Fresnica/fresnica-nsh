import type { AccountSignerRepository } from '../account/AccountSignerRepository';
import { isPendingMnemonicSigner } from '../account/pendingMnemonicDraft';
import { protectedSignerVerificationIdentity } from './verifyExistingAppPassphrase';
import type { SignerRecord } from '../signer/types';
import type { FresnicaSdkPort } from '../ports/FresnicaSdkPort';
import type { WalletProtectionUpdateGate } from './wholeTransactionProtectionGate';

export type ApplicationSecurityDependencies = Readonly<{
  sdk: FresnicaSdkPort;
  repository: AccountSignerRepository;
  wholeTransactionProtection?: WalletProtectionUpdateGate;
}>;

export type SystemAuthStatus = Readonly<{
  available: boolean;
  domainInitialized: boolean;
  protectedSignerCount: number;
  enrolledSignerCount: number;
}>;

export type EnableSystemAuthResult = Readonly<{
  status: SystemAuthStatus;
  failedSignerPublicKeys: readonly string[];
}>;

export async function getSystemAuthStatus(dependencies: ApplicationSecurityDependencies): Promise<SystemAuthStatus> {
  const protectedSigners = protectedSoftwareSigners(dependencies.repository.listSigners());
  const available = await dependencies.sdk.canUseSystemAuth();
  const domainInitialized = await dependencies.sdk.hasSystemAuthDomain();

  if (!domainInitialized || protectedSigners.length === 0) {
    return {
      available,
      domainInitialized,
      protectedSignerCount: protectedSigners.length,
      enrolledSignerCount: 0,
    };
  }

  const enrollment = await Promise.all(
    protectedSigners.map(signer => dependencies.sdk.hasSignerSystemAuth(signer.envelopeJson!, signer.publicKey)),
  );

  return {
    available,
    domainInitialized,
    protectedSignerCount: protectedSigners.length,
    enrolledSignerCount: enrollment.filter(Boolean).length,
  };
}

type EnableSystemAuthInput = Readonly<{ appPassphrase: string; reason: string }>;

export function enableSystemAuth(
  dependencies: ApplicationSecurityDependencies,
  input: EnableSystemAuthInput,
): Promise<EnableSystemAuthResult> {
  const work = () => enrollSystemAuth(dependencies, input);
  return dependencies.wholeTransactionProtection ? dependencies.wholeTransactionProtection.runExclusive(work) : work();
}

// Called only after Settings authorizes a fresh, explicitly scoped request. Never infer consent from existing keychain rows.
export type ReviewedSignerEnrollment = Readonly<{ envelopeJson: string; expectedSignerPublicKey: string }>;

export function reviewedSignerEnrollments(repository: AccountSignerRepository): ReviewedSignerEnrollment[] {
  const unique = new Map<string, ReviewedSignerEnrollment>();
  for (const signer of protectedSoftwareSigners(repository.listSigners())) {
    const envelopeJson = signer.envelopeJson!;
    const previous = unique.get(signer.publicKey);
    if (previous && previous.envelopeJson !== envelopeJson) throw new Error('ambiguous-signer-enrollment');
    unique.set(signer.publicKey, { envelopeJson, expectedSignerPublicKey: signer.publicKey });
  }
  return [...unique.values()];
}

export type ReviewedEnrollmentReceipt = (signers: readonly ReviewedSignerEnrollment[]) => Promise<string | null>;

export async function isReviewedSigningConsentCurrent(
  repository: AccountSignerRepository,
  consent: () => string | undefined,
  readNativeReceipt: ReviewedEnrollmentReceipt,
): Promise<boolean> {
  try {
    const expected = consent();
    if (!expected) return false;
    const inventory = protectedSignerVerificationIdentity(repository);
    const targets = reviewedSignerEnrollments(repository);
    if (!targets.length) return false;
    const receipt = await readNativeReceipt(targets);
    return receipt === expected && consent() === expected &&
      protectedSignerVerificationIdentity(repository) === inventory;
  } catch {
    return false;
  }
}

type ReviewedSigningBatch = (
  signers: readonly ReviewedSignerEnrollment[],
  appPassphrase: string,
) => Promise<boolean>;

export function enrollReviewedSigning(
  dependencies: ApplicationSecurityDependencies,
  input: EnableSystemAuthInput,
  assertCurrent: () => void,
  registerBatch: ReviewedSigningBatch,
  readNativeReceipt: ReviewedEnrollmentReceipt,
  initializeFirstDomain?: (reason: string) => Promise<boolean>,
): Promise<string> {
  const work = async () => {
    assertCurrent();
    const inventory = protectedSignerVerificationIdentity(dependencies.repository);
    const check = () => {
      assertCurrent();
      if (protectedSignerVerificationIdentity(dependencies.repository) !== inventory)
        throw new Error('authorization-context-changed');
    };
    const signers = reviewedSignerEnrollments(dependencies.repository);
    if (signers.length === 0) throw new Error('protected-signer-required');
    if (!(await dependencies.sdk.canUseSystemAuth())) throw new Error('system-auth-unavailable');
    check();
    if (!(await dependencies.sdk.hasSystemAuthDomain())) {
      check();
      // Only the guarded native operation may distinguish a fresh install from an unavailable old domain.
      if (!initializeFirstDomain || (await initializeFirstDomain(input.reason)) !== true) {
        throw new Error('system-auth-not-enrolled');
      }
    }
    check();
    const enrolled = await registerBatch(signers, input.appPassphrase);
    check();
    if (enrolled !== true) throw new Error('system-auth-registration-failed');
    const receipt = await readNativeReceipt(signers);
    check();
    if (!receipt || !/^[a-f0-9]{64}$/.test(receipt)) throw new Error('system-auth-registration-failed');
    return receipt;
  };
  return dependencies.wholeTransactionProtection ? dependencies.wholeTransactionProtection.runExclusive(work) : work();
}

async function enrollSystemAuth(
  dependencies: ApplicationSecurityDependencies,
  input: EnableSystemAuthInput,
  assertCurrent: () => void = () => {},
): Promise<EnableSystemAuthResult> {
  assertCurrent();
  const protectedSigners = protectedSoftwareSigners(dependencies.repository.listSigners());
  if (protectedSigners.length === 0) {
    throw new Error('protected-signer-required');
  }

  if (!(await dependencies.sdk.canUseSystemAuth())) {
    throw new Error('system-auth-unavailable');
  }

  assertCurrent();
  const domainAlreadyInitialized = await dependencies.sdk.hasSystemAuthDomain();
  assertCurrent();
  if (!domainAlreadyInitialized) {
    if ((await dependencies.sdk.initializeSystemAuth(input.reason)) !== true)
      throw new Error('system-auth-registration-failed');
  }

  const failedSignerPublicKeys: string[] = [];
  let firstRegistrationError: unknown;

  for (const signer of protectedSigners) {
    assertCurrent();
    try {
      if ((await dependencies.sdk.registerSignerSystemAuth({
        envelopeJson: signer.envelopeJson!,
        appPassphrase: input.appPassphrase,
        expectedSignerPublicKey: signer.publicKey,
      })) !== true) throw new Error('system-auth-registration-failed');
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'user-cancel') throw error;
      failedSignerPublicKeys.push(signer.publicKey);
      if (firstRegistrationError === undefined) {
        firstRegistrationError = error;
      }
    }
  }

  assertCurrent();
  if (failedSignerPublicKeys.length === protectedSigners.length) {
    if (!domainAlreadyInitialized) {
      await dependencies.sdk.removeSystemAuthDomain();
    }
    throw firstRegistrationError ?? new Error('system-auth-registration-failed');
  }

  return {
    status: await getSystemAuthStatus(dependencies),
    failedSignerPublicKeys,
  };
}

export function disableSystemAuth(dependencies: ApplicationSecurityDependencies): Promise<SystemAuthStatus> {
  const work = async () => {
    if (await dependencies.sdk.hasSystemAuthDomain()) {
      await dependencies.sdk.removeSystemAuthDomain();
    }
    return getSystemAuthStatus(dependencies);
  };
  return dependencies.wholeTransactionProtection ? dependencies.wholeTransactionProtection.runExclusive(work) : work();
}

function protectedSoftwareSigners(signers: readonly SignerRecord[]): SignerRecord[] {
  return signers.filter(signer =>
    signer.kind === 'protected-software' && Boolean(signer.envelopeJson) && !isPendingMnemonicSigner(signer),
  );
}
