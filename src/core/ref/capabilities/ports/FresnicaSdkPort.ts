import type {
  AccountIdentity,
  ApplyEd25519SignatureInput,
  DeriveMnemonicSignerInput,
  Ed25519SigningRequest,
  GeneratedSigner,
  GenerateMnemonicInput,
  PrepareEd25519SigningInput,
  ProtectedSigner,
  ProtectMnemonicInput,
  ProtectSecretInput,
  RegisterSignerSystemAuthInput,
  VerifyProtectedSignerPassphraseInput,
  ReprotectInput,
  RevealedSigningMaterial,
  RevealInput,
  SignMessageWithPassphraseInput,
  SignSorobanAuthorizationWithPassphraseInput,
  SignSorobanAuthorizationWithSystemAuthInput,
  SignMessageWithSystemAuthInput,
  SignWithPassphraseInput,
  SignWithSystemAuthInput,
} from './fresnicaTypes';

export interface FresnicaSdkPort {
  parseAccount(address: string): Promise<AccountIdentity>;
  protectSecret(input: ProtectSecretInput): Promise<ProtectedSigner>;
  protectMnemonic(input: ProtectMnemonicInput): Promise<ProtectedSigner>;
  generateMnemonic(input: GenerateMnemonicInput): Promise<GeneratedSigner>;
  deriveMnemonicSigner(input: DeriveMnemonicSignerInput): Promise<ProtectedSigner>;
  reprotect(input: ReprotectInput): Promise<ProtectedSigner>;
  reveal(input: RevealInput): Promise<RevealedSigningMaterial>;
  prepareEd25519Signing(input: PrepareEd25519SigningInput): Promise<Ed25519SigningRequest>;
  applyEd25519Signature(input: ApplyEd25519SignatureInput): Promise<string>;
  canUseSystemAuth(): Promise<boolean>;
  hasSystemAuthDomain(): Promise<boolean>;
  initializeSystemAuth(reason: string): Promise<boolean>;
  registerSignerSystemAuth(input: RegisterSignerSystemAuthInput): Promise<boolean>;
  verifyProtectedSignerPassphrase(input: VerifyProtectedSignerPassphraseInput): Promise<boolean>;
  hasSignerSystemAuth(envelopeJson: string, expectedSignerPublicKey: string): Promise<boolean>;
  removeSignerSystemAuth(expectedSignerPublicKey: string): Promise<boolean>;
  removeSystemAuthDomain(): Promise<boolean>;
  signMessageWithSystemAuth(input: SignMessageWithSystemAuthInput): Promise<string>;
  signMessageWithPassphrase(input: SignMessageWithPassphraseInput): Promise<string>;
  signSorobanAuthorizationWithPassphrase?(input: SignSorobanAuthorizationWithPassphraseInput): Promise<string>;
  signReviewedAuthorizationWithStrictBiometrics?(
    input: SignSorobanAuthorizationWithSystemAuthInput,
    isCurrent: () => boolean,
  ): Promise<string>;
  // Mobile capability synthesized by the protection gate only for an attested strict adapter.
  // Not a Native SDK method. The native call remains signWithSystemAuth.
  signReviewedWithStrictBiometrics?(input: SignWithSystemAuthInput, isCurrent: () => boolean): Promise<string>;
  signWithSystemAuth(input: SignWithSystemAuthInput): Promise<string>;
  signWithPassphrase(input: SignWithPassphraseInput): Promise<string>;
}
