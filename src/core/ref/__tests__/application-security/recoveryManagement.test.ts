// Migrated verbatim from ref-mobile/src/capabilities/application-security/__tests__/recoveryManagement.test.ts
import "nsh/test";
import { expect, it, jest } from "../jestShim";
import { createSecuritySettings, DEFAULT_SECURITY_PREFERENCES } from '../../capabilities/application-security/securitySettings';
import type { FresnicaSdkPort } from '../../capabilities/ports/FresnicaSdkPort';
import { InMemoryAccountSignerRepository } from '../../platform/persistence/memory/InMemoryAccountSignerRepository';
import {
  changeWalletPassphrase,
  revealRecoveryMaterial,
  recoverySigners,
  type RecoveryManagementDependencies,
} from '../../capabilities/application-security/recoveryManagement';
const now = new Date('2026-11-12T00:00:00Z');
function setup() {
  const repository = new InMemoryAccountSignerRepository();
  for (const [id, networkId, hidden] of [
    ['a', 'stellar-mainnet', false],
    ['b', 'stellar-testnet', true],
  ] as const) {
    repository.createAccountWithSigner({
      account: {
        id,
        address: `G${id}`,
        networkId,
        hidden,
        label: id,
        identityKind: 'classic',
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      },
      signer: {
        id,
        publicKey: `G${id}`,
        kind: 'protected-software',
        recoveryKind: 'mnemonic',
        backupState: 'confirmed',
        envelopeJson: `old-${id}`,
        createdAt: now,
        updatedAt: now,
      },
      attachedAt: now,
    });
  }
  const sdk = {
    reveal: jest.fn(async () => ({ kind: 'mnemonic', mnemonic: 'words', index: 0 })),
    reprotect: jest.fn(async (input: { expectedSignerPublicKey: string }) => ({
      signerPublicKey: input.expectedSignerPublicKey,
      envelopeJson: `new-${input.expectedSignerPublicKey}`,
    })),
    verifyProtectedSignerPassphrase: jest.fn(async () => true),
    hasSystemAuthDomain: jest.fn(async () => true),
    removeSystemAuthDomain: jest.fn(async () => true),
    hasSignerSystemAuth: jest.fn(async (_envelope: string, _key: string) => true),
    registerSignerSystemAuth: jest.fn(async (_input: Parameters<FresnicaSdkPort['registerSignerSystemAuth']>[0]) => true),
  };
  const deps: RecoveryManagementDependencies = {
    repository,
    sdk: sdk as unknown as FresnicaSdkPort,
    assertCurrent: jest.fn(),
    hasUnresolvedSubmission: () => false,
    now: () => new Date(now.getTime() + 1),
  };
  return { deps, repository, sdk };
}
const rotation = () => ({
  currentPassphrase: 'old-passphrase',
  newPassphrase: 'new-strong-passphrase',
  confirmation: 'new-strong-passphrase',
  signal: new AbortController().signal,
});
const reveal = () => ({ accountId: 'a', signerId: 'a', passphrase: 'fresh', signal: new AbortController().signal });
it('reveals only the attached exact signer through fresh SDK authentication', async () => {
  const { deps, sdk } = setup();
  await expect(revealRecoveryMaterial(deps, reveal())).resolves.toMatchObject({ kind: 'mnemonic' });
  expect(sdk.reveal).toHaveBeenCalledWith({
    envelopeJson: 'old-a',
    freshAppPassphrase: 'fresh',
    expectedSignerPublicKey: 'Ga',
  });
  await expect(revealRecoveryMaterial(deps, { ...reveal(), signerId: 'b' })).rejects.toThrow();
  expect(sdk.reveal).toHaveBeenCalledTimes(1);
});
it('rejects late cancelled, changed-inventory and wrong-kind results', async () => {
  for (const mode of ['cancel', 'inventory', 'kind']) {
    const { deps, repository, sdk } = setup();
    const controller = new AbortController();
    sdk.reveal.mockImplementationOnce(async () => {
      if (mode === 'cancel') controller.abort();
      if (mode === 'inventory') repository.setSignerBackupState('a', 'pending', now);
      return { kind: mode === 'kind' ? 'secret' : 'mnemonic', mnemonic: 'words', index: 0 };
    });
    await expect(revealRecoveryMaterial(deps, { ...reveal(), signal: controller.signal })).rejects.toThrow();
  }
});
it('excludes pending backups and watch-only accounts', () => {
  const { repository } = setup();
  repository.setSignerBackupState('a', 'pending', now);
  expect(recoverySigners(repository, 'a')).toEqual([]);
  expect(recoverySigners(repository, 'missing')).toEqual([]);
});
it('stages all cross-network/hidden signers and restores exact registrations only after atomic commit', async () => {
  const { deps, repository, sdk } = setup();
  repository.attachSigner('b', 'a', now);
  const commit = jest.spyOn(repository, 'replaceProtection');
  sdk.registerSignerSystemAuth.mockImplementation(async () => {
    expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['new-Ga', 'new-Gb']);
    return true;
  });
  await changeWalletPassphrase(deps, rotation());
  expect(sdk.reprotect).toHaveBeenCalledTimes(2);
  expect(sdk.verifyProtectedSignerPassphrase).toHaveBeenCalledTimes(2);
  expect(sdk.removeSystemAuthDomain).not.toHaveBeenCalled();
  expect(sdk.hasSignerSystemAuth.mock.calls).toEqual([['old-a', 'Ga'], ['old-b', 'Gb']]);
  expect(sdk.registerSignerSystemAuth.mock.calls.flat()).toEqual([
    { envelopeJson: 'new-Ga', appPassphrase: rotation().newPassphrase, expectedSignerPublicKey: 'Ga' },
    { envelopeJson: 'new-Gb', appPassphrase: rotation().newPassphrase, expectedSignerPublicKey: 'Gb' },
  ]);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['new-Ga', 'new-Gb']);
  expect(repository.listSignersForAccount('b')).toHaveLength(2);
});
it.each(['stage', 'identity', 'verify', 'cancel', 'concurrent', 'commit'])(
  'keeps all old envelopes on %s failure',
  async mode => {
    const { deps, repository, sdk } = setup();
    const before = repository.listSigners();
    const input = rotation();
    const controller = new AbortController();
    input.signal = controller.signal;
    if (mode === 'stage') sdk.reprotect.mockRejectedValueOnce(new Error('wrong-password'));
    if (mode === 'identity') sdk.reprotect.mockResolvedValueOnce({ signerPublicKey: 'GWRONG', envelopeJson: 'new' });
    if (mode === 'verify') sdk.verifyProtectedSignerPassphrase.mockResolvedValueOnce(false);
    if (mode === 'commit')
      jest.spyOn(repository, 'replaceProtection').mockImplementation(() => {
        throw new Error('disk-full');
      });
    if (mode === 'cancel' || mode === 'concurrent')
      sdk.verifyProtectedSignerPassphrase.mockImplementationOnce(async () => {
        if (mode === 'cancel') controller.abort();
        else repository.setSignerBackupState('a', 'not-required', now);
        return true;
      });
    await expect(changeWalletPassphrase(deps, input)).rejects.toThrow();
    expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(before.map(s => s.envelopeJson));
    expect(sdk.registerSignerSystemAuth).not.toHaveBeenCalled();
  },
);
it('keeps both original signers and the old password path after the second native reprotect fails', async () => {
  const { deps, repository, sdk } = setup();
  const enrolled = new Set(['Ga', 'Gb']);
  sdk.reprotect
    .mockImplementationOnce(async ({ expectedSignerPublicKey }) => {
      // Model the new adapter's pre-return revocation without an actual native enrollment.
      enrolled.delete(expectedSignerPublicKey);
      return { signerPublicKey: expectedSignerPublicKey, envelopeJson: 'staged-a' };
    })
    .mockRejectedValueOnce(new Error('second-native-stage-failed'));
  const commit = jest.spyOn(repository, 'replaceProtection');
  await expect(changeWalletPassphrase(deps, rotation())).rejects.toThrow('second-native-stage-failed');
  expect(commit).not.toHaveBeenCalled();
  expect(repository.listSigners().map(signer => signer.envelopeJson)).toEqual(['old-a', 'old-b']);
  expect([...enrolled]).toEqual(['Gb']);
  expect(sdk.removeSystemAuthDomain).not.toHaveBeenCalled();
  const appPassphrase = rotation().currentPassphrase;
  for (const id of ['a', 'b']) {
    await revealRecoveryMaterial(deps, { ...reveal(), accountId: id, signerId: id, passphrase: appPassphrase });
    expect(sdk.reveal).toHaveBeenLastCalledWith({
      envelopeJson: 'old-' + id,
      expectedSignerPublicKey: 'G' + id,
      freshAppPassphrase: appPassphrase,
    });
  }
});
it('blocks pending submissions/backups, mismatch, weak and unchanged new passwords before any SDK write', async () => {
  for (const mode of ['submission', 'backup', 'confirmation', 'weak', 'same']) {
    const { deps, repository, sdk } = setup();
    const input = rotation();
    if (mode === 'submission') Object.assign(deps, { hasUnresolvedSubmission: () => true });
    if (mode === 'backup') repository.setSignerBackupState('a', 'pending', now);
    if (mode === 'confirmation') input.confirmation = 'different';
    if (mode === 'weak') input.newPassphrase = input.confirmation = 'short';
    if (mode === 'same') input.currentPassphrase = input.newPassphrase;
    await expect(changeWalletPassphrase(deps, input)).rejects.toThrow();
    expect(sdk.reprotect).not.toHaveBeenCalled();
  }
});
it('repository rejects a partial set and stale inventory without changing either envelope', () => {
  const { repository } = setup();
  const captured = repository.listSigners().map(s => ({ ...s }));
  expect(() =>
    repository.replaceProtection(
      captured,
      [{ id: 'a', protectedSigner: { signerPublicKey: 'Ga', envelopeJson: 'new' } }],
      now,
    ),
  ).toThrow();
  repository.setSignerBackupState('b', 'not-required', now);
  expect(() => repository.replaceProtection(captured, [], now)).toThrow();
  expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['old-a', 'old-b']);
});

it('requires per-operation risk acceptance for a short new passphrase and never permits a weak override', async () => {
  const { deps, sdk } = setup();
  const input = { ...rotation(), newPassphrase: 'river sky', confirmation: 'river sky' };
  await expect(changeWalletPassphrase(deps, input)).rejects.toThrow('app-passphrase-short-risk-required');
  expect(sdk.reprotect).not.toHaveBeenCalled();
  await expect(
    changeWalletPassphrase(deps, {
      ...input,
      shortPassphraseRiskAccepted: true,
      newPassphrase: '111111111111111',
      confirmation: '111111111111111',
    }),
  ).rejects.toThrow('app-passphrase-numeric-only');
  expect(sdk.reprotect).not.toHaveBeenCalled();
  await expect(changeWalletPassphrase(deps, { ...input, shortPassphraseRiskAccepted: true })).resolves.toBeUndefined();
  expect(sdk.reprotect).toHaveBeenCalledTimes(2);
});

it('does not register a new signer or initialize an absent device domain during rotation', async () => {
  const one = setup();
  one.sdk.hasSignerSystemAuth.mockResolvedValueOnce(false);
  await changeWalletPassphrase(one.deps, rotation());
  expect(one.sdk.registerSignerSystemAuth).toHaveBeenCalledTimes(1);
  expect(one.sdk.registerSignerSystemAuth.mock.calls[0][0].expectedSignerPublicKey).toBe('Gb');
  const none = setup();
  none.sdk.hasSystemAuthDomain.mockResolvedValueOnce(false);
  await changeWalletPassphrase(none.deps, rotation());
  expect(none.sdk.hasSignerSystemAuth).not.toHaveBeenCalled();
  expect(none.sdk.registerSignerSystemAuth).not.toHaveBeenCalled();
  expect(none.repository.listSigners()[0].envelopeJson).toBe('new-Ga');
});

it('retains the new passphrase after post-commit registration fails and tries other previously enrolled signers', async () => {
  const { deps, repository, sdk } = setup();
  sdk.registerSignerSystemAuth.mockRejectedValueOnce(new Error('device-auth-unavailable'));
  await expect(changeWalletPassphrase(deps, rotation())).resolves.toBeUndefined();
  expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['new-Ga', 'new-Gb']);
  expect(sdk.registerSignerSystemAuth).toHaveBeenCalledTimes(2);
  expect(sdk.removeSystemAuthDomain).not.toHaveBeenCalled();
});

it('stops further native enrollment when the UI retires after the atomic write', async () => {
  const { deps, repository, sdk } = setup();
  const controller = new AbortController();
  sdk.registerSignerSystemAuth.mockImplementationOnce(async () => {
    controller.abort();
    return true;
  });
  await changeWalletPassphrase(deps, { ...rotation(), signal: controller.signal });
  expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['new-Ga', 'new-Gb']);
  expect(sdk.registerSignerSystemAuth).toHaveBeenCalledTimes(1);
});

it('retires the old session before the first native write, even when registration hangs', async () => {
  const { deps, repository, sdk } = setup();
  const controller = new AbortController();
  const lock = jest.fn();
  let notifyRegistration!: () => void;
  let finishRegistration!: (result: boolean) => void;
  const registered = new Promise<void>(resolve => { notifyRegistration = resolve; });
  sdk.registerSignerSystemAuth.mockImplementationOnce(() => {
    notifyRegistration();
    return new Promise(resolve => { finishRegistration = resolve; });
  });
  const changing = changeWalletPassphrase({ ...deps, retireAfterPassphraseChange: lock },
    { ...rotation(), signal: controller.signal });
  await registered;
  expect(lock).toHaveBeenCalledTimes(1);
  expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['new-Ga', 'new-Gb']);
  controller.abort();
  expect(lock).toHaveBeenCalledTimes(1);
  finishRegistration(true);
  await expect(changing).resolves.toBeUndefined();
  expect(lock).toHaveBeenCalledTimes(1);
  expect(sdk.registerSignerSystemAuth).toHaveBeenCalledTimes(1);
});

it('retires authorization after success but does not retire it as though an unsuccessful rotation committed', async () => {
  const { deps, sdk } = setup();
  const lock = jest.fn();
  const testDeps = { ...deps, retireAfterPassphraseChange: lock };
  sdk.reprotect.mockRejectedValueOnce(new Error('wrong-password'));
  await expect(changeWalletPassphrase(testDeps, rotation())).rejects.toThrow();
  expect(lock).not.toHaveBeenCalled();
  await changeWalletPassphrase(testDeps, rotation());
  expect(lock).toHaveBeenCalledTimes(1);
});

it.each(['success', 'stale', 'disabled', 'failed registration', 'revoked', 'cancelled'])(
  'does not reuse an old signing receipt during passphrase rotation: %s',
  async mode => {
    const { deps, repository, sdk } = setup();
    const oldReceipt = 'a'.repeat(64);
    const newReceipt = 'b'.repeat(64);
    const controller = new AbortController();
    let registered = 0;
    const settings = createSecuritySettings({
      repository, sdk: deps.sdk,
      store: {
        load: () => ({
          ...DEFAULT_SECURITY_PREFERENCES,
          biometricTransactionSigning: mode !== 'disabled',
          reviewedSigningEnrollmentReceipt: oldReceipt,
        }),
        save: jest.fn(),
      },
      assertOpen: () => {},
      getAccess: () => ({ foreground: true, locked: false }),
      developerMode: () => false,
      applyScreenProtection: async () => {},
      isReviewedSigningCurrent: async (): Promise<boolean> => mode !== 'stale' &&
        settings.getSnapshot().reviewedSigningEnrollmentReceipt === (registered === 2 ? newReceipt : oldReceipt),
      readRotatedReviewedSigningReceipt: async () => {
        expect(registered).toBe(2);
        expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['new-Ga', 'new-Gb']);
        if (mode === 'revoked') await settings.update({ biometricTransactionSigning: false }, 'fresh', controller.signal);
        if (mode === 'cancelled') controller.abort();
        return newReceipt;
      },
    });
    sdk.registerSignerSystemAuth.mockImplementation(async () => {
      registered += 1;
      return mode !== 'failed registration';
    });
    await expect(changeWalletPassphrase({
      ...deps, captureReviewedSigningRotation: settings.captureReviewedSigningRotation,
    }, { ...rotation(), signal: controller.signal })).resolves.toBeUndefined();
    expect(settings.getSnapshot().reviewedSigningEnrollmentReceipt).toBe(
      mode === 'success' ? newReceipt : ['disabled', 'revoked'].includes(mode) ? undefined : oldReceipt,
    );
    expect(await settings.isReviewedSigningCurrent()).toBe(mode === 'success');
    expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['new-Ga', 'new-Gb']);
  },
);

it.each(['domain', 'second signer', 'receipt'])('rotates without restoring unproven enrollment on failed %s read', async mode => {
  const { deps, repository, sdk } = setup();
  const failure = new Error('unavailable');
  if (mode === 'domain') sdk.hasSystemAuthDomain.mockRejectedValueOnce(failure);
  if (mode === 'second signer') sdk.hasSignerSystemAuth.mockResolvedValueOnce(true).mockRejectedValueOnce(failure);
  const capture = jest.fn(async () => { throw failure; });
  await changeWalletPassphrase({ ...deps, captureReviewedSigningRotation: capture }, rotation());
  expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['new-Ga', 'new-Gb']);
  expect(sdk.registerSignerSystemAuth).not.toHaveBeenCalled();
  expect(capture).toHaveBeenCalledTimes(mode === 'receipt' ? 1 : 0);
});

it('does not swallow cancellation during a failed enrollment lookup', async () => {
  const { deps, sdk } = setup();
  const owner = new AbortController();
  sdk.hasSignerSystemAuth.mockImplementationOnce(async () => {
    owner.abort();
    throw new Error('unavailable');
  });
  await expect(changeWalletPassphrase(deps, { ...rotation(), signal: owner.signal })).rejects.toThrow('context-changed');
  expect(sdk.reprotect).not.toHaveBeenCalled();
});

it.each(['lookup', 'registration', 'receipt'])('bounds stalled %s and refuses late renewal', async mode => {
  jest.useFakeTimers();
  try {
    const { deps, repository, sdk } = setup();
    const retire = jest.fn();
    const save = jest.fn();
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    if (mode === 'lookup') sdk.hasSignerSystemAuth.mockImplementationOnce(async () => { await wait; return true; });
    if (mode === 'registration') sdk.registerSignerSystemAuth.mockImplementationOnce(async () => { await wait; return true; });
    const settings = createSecuritySettings({
      repository, sdk: deps.sdk,
      store: { load: () => ({ ...DEFAULT_SECURITY_PREFERENCES, biometricTransactionSigning: true,
        reviewedSigningEnrollmentReceipt: 'a'.repeat(64) }), save },
      assertOpen: () => {}, getAccess: () => ({ foreground: true, locked: false }),
      developerMode: () => false, applyScreenProtection: async () => {},
      isReviewedSigningCurrent: async () => true,
      readRotatedReviewedSigningReceipt: async () => { await wait; return 'b'.repeat(64); },
    });
    const changing = changeWalletPassphrase({ ...deps, retireAfterPassphraseChange: retire,
      captureReviewedSigningRotation: settings.captureReviewedSigningRotation }, rotation());
    await jest.advanceTimersByTimeAsync(5001);
    await expect(changing).resolves.toBeUndefined();
    expect(retire).toHaveBeenCalledTimes(1);
    expect(repository.listSigners().map(s => s.envelopeJson)).toEqual(['new-Ga', 'new-Gb']);
    finish();
    await jest.advanceTimersByTimeAsync(1);
    expect(save).not.toHaveBeenCalled();
    expect(sdk.registerSignerSystemAuth).toHaveBeenCalledTimes(mode === 'lookup' ? 0 : mode === 'registration' ? 1 : 2);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

it.each([true, false])('restores only through the new revision after unmount (current = %s)', async current => {
  const { deps, sdk, repository } = setup();
  const screen = new AbortController();
  const register = jest.fn(async () => true);
  const renew = jest.fn(async (check: () => void, signal: AbortSignal) => {
    check();
    expect(signal.aborted).toBe(false);
  });
  await changeWalletPassphrase({
    ...deps,
    captureReviewedSigningRotation: async () => renew,
    retireAfterPassphraseChange: () => {
      screen.abort();
      return {
        listSigners: () => {
          if (!current) throw new Error('session-retired');
          return repository.listSigners();
        },
        registerSignerSystemAuth: register,
      };
    },
  }, { ...rotation(), signal: screen.signal });
  expect(sdk.registerSignerSystemAuth).not.toHaveBeenCalled();
  expect(register).toHaveBeenCalledTimes(current ? 2 : 0);
  expect(renew).toHaveBeenCalledTimes(current ? 1 : 0);
});
