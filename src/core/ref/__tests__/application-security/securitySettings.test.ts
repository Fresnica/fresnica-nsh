// Migrated verbatim from ref-mobile/src/capabilities/application-security/__tests__/securitySettings.test.ts
import "nsh/test";
import { expect, it, jest } from "../jestShim";
import { createSecuritySettings, DEFAULT_SECURITY_PREFERENCES, validateSecurityPreferences } from '../../capabilities/application-security/securitySettings';
import { InMemoryAccountSignerRepository } from '../../platform/persistence/memory/InMemoryAccountSignerRepository';
import type { FresnicaSdkPort } from '../../capabilities/ports/FresnicaSdkPort';
function fixture(protectedWallet = true, enrollReviewedSigning?: jest.Mock<Promise<string>>, isReviewedSigningCurrent?: () => Promise<boolean>) {
  const repository = new InMemoryAccountSignerRepository();
  if (protectedWallet)
    repository.createSigner({
      id: 's',
      kind: 'protected-software',
      publicKey: 'fixture',
      envelopeJson: 'fixture-envelope',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  const verify = jest.fn(async () => true),
    save = jest.fn(),
    apply = jest.fn(async () => {});
  let foreground = true,
    developer = false;
  const settings = createSecuritySettings({
    repository,
    sdk: { verifyProtectedSignerPassphrase: verify } as unknown as FresnicaSdkPort,
    store: { load: () => undefined, save },
    assertOpen: () => {},
    getAccess: () => ({ foreground, locked: false }),
    developerMode: () => developer,
    applyScreenProtection: apply,
    enrollReviewedSigning,
    isReviewedSigningCurrent,
  });
  return {
    settings,
    verify,
    save,
    apply,
    background: () => {
      foreground = false;
    },
    developer: () => {
      developer = true;
    },
  };
}
it('verifies a fresh passphrase on every protected change and never publishes a failed save', async () => {
  const f = fixture();
  f.verify.mockResolvedValueOnce(false);
  await expect(f.settings.update({ biometricUnlock: false }, 'wrong', new AbortController().signal)).rejects.toThrow();
  expect(f.save).not.toHaveBeenCalled();
  expect(f.settings.getSnapshot()).toBe(DEFAULT_SECURITY_PREFERENCES);
  await f.settings.update({ biometricUnlock: false }, 'fresh', new AbortController().signal);
  expect(f.settings.getSnapshot().biometricUnlock).toBe(false);
  expect(f.verify).toHaveBeenCalledTimes(2);
  f.save.mockImplementationOnce(() => {
    throw new Error('persistence');
  });
  await expect(f.settings.update({ backgroundTimeoutMs: 0 }, 'fresh', new AbortController().signal)).rejects.toThrow();
  expect(f.settings.getSnapshot().backgroundTimeoutMs).toBe(30000);
  expect(f.apply).toHaveBeenLastCalledWith(true);
});
it.each(['background', 'abort', 'close'] as const)('rejects a late verified change after %s', async why => {
  const f = fixture();
  let finish!: (v: boolean) => void;
  f.verify.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  const owner = new AbortController();
  const result = f.settings.update({ backgroundTimeoutMs: 300000 }, 'fresh', owner.signal);
  if (why === 'background') f.background();
  if (why === 'abort') owner.abort();
  if (why === 'close') f.settings.close();
  finish(true);
  await expect(result).rejects.toThrow();
  expect(f.save).not.toHaveBeenCalled();
});
it('requires Developer Mode and native success before allowing screenshots; watch-only invents no passphrase', async () => {
  const f = fixture(false);
  await expect(
    f.settings.update({ screenCaptureProtection: false }, '', new AbortController().signal),
  ).rejects.toThrow();
  f.developer();
  f.apply.mockRejectedValueOnce(new Error('native-unavailable'));
  await expect(
    f.settings.update({ screenCaptureProtection: false }, '', new AbortController().signal),
  ).rejects.toThrow();
  expect(f.save).not.toHaveBeenCalled();
  await f.settings.update({ screenCaptureProtection: false }, '', new AbortController().signal);
  expect(f.settings.getSnapshot().screenCaptureProtection).toBe(false);
  expect(f.verify).not.toHaveBeenCalled();
});
it('accepts only bounded lock durations and safe shape', () => {
  for (const value of [-1, 1, 30001, '30000', Infinity])
    expect(() =>
      validateSecurityPreferences({ ...DEFAULT_SECURITY_PREFERENCES, backgroundTimeoutMs: value }),
    ).toThrow();
});
it('defaults corrupt persisted settings and preserves valid settings across controller recreation', async () => {
  const repository = new InMemoryAccountSignerRepository();
  let record: unknown = { biometricUnlock: true, backgroundTimeoutMs: -1, screenCaptureProtection: false };
  const dependencies = {
    repository,
    sdk: {} as FresnicaSdkPort,
    store: {
      load: () => record,
      save: (next: unknown) => {
        record = next;
      },
    },
    assertOpen: () => {},
    getAccess: () => ({ foreground: true, locked: false }),
    developerMode: () => true,
    applyScreenProtection: async () => {},
  };
  const first = createSecuritySettings(dependencies);
  expect(first.getSnapshot()).toBe(DEFAULT_SECURITY_PREFERENCES);
  await first.update({ backgroundTimeoutMs: 0, biometricUnlock: false }, '', new AbortController().signal);
  first.close();
  expect(createSecuritySettings(dependencies).getSnapshot()).toMatchObject({
    backgroundTimeoutMs: 0,
    biometricUnlock: false,
  });
});

it('never treats a legacy unlock setting or an enrollment-less build as signing consent', async () => {
  const f = fixture();
  expect(validateSecurityPreferences({ biometricUnlock: true, backgroundTimeoutMs: 30000,
    screenCaptureProtection: true }).biometricTransactionSigning).toBe(false);
  await expect(f.settings.update({ biometricTransactionSigning: true }, 'fresh', new AbortController().signal,
    'Sign reviewed transactions')).rejects.toThrow('reviewed-signing-enrollment-unavailable');
  expect(f.save).not.toHaveBeenCalled();
});

it('requires an authorized passphrase, explicit scope and completed enrollment before saving consent', async () => {
  const enroll = jest.fn(async () => 'a'.repeat(64));
  const f = fixture(true, enroll);
  f.verify.mockResolvedValueOnce(false);
  await expect(f.settings.update({ biometricTransactionSigning: true }, 'wrong', new AbortController().signal,
    'Sign reviewed transactions')).rejects.toThrow();
  expect(enroll).not.toHaveBeenCalled();
  await f.settings.update({ biometricTransactionSigning: true }, 'fresh', new AbortController().signal,
    'Sign reviewed transactions');
  expect(enroll).toHaveBeenCalledWith('fresh', 'Sign reviewed transactions', expect.any(Function));
  expect(f.settings.getSnapshot().biometricTransactionSigning).toBe(true);
  await f.settings.update({ biometricTransactionSigning: false }, 'fresh', new AbortController().signal);
  expect(enroll).toHaveBeenCalledTimes(1);
  expect(f.settings.getSnapshot().biometricTransactionSigning).toBe(false);
});

it.each(['user-cancel', 'background'])('does not persist a retired or cancelled native enrollment: %s', async result => {
  const cancelled = Object.assign(new Error('cancelled'), { code: 'user-cancel' });
  const enroll = jest.fn(async () => 'a'.repeat(64));
  const f = fixture(true, enroll);
  enroll.mockImplementationOnce(async () => {
    if (result === 'user-cancel') throw cancelled;
    f.background();
    return 'a'.repeat(64);
  });
  await expect(f.settings.update({ biometricTransactionSigning: true }, 'fresh', new AbortController().signal,
    'Sign reviewed transactions')).rejects.toThrow();
  expect(f.save).not.toHaveBeenCalled();
  expect(f.settings.getSnapshot().biometricTransactionSigning).toBe(false);
});

it('does not treat persisted legacy boolean consent as authorized on restart', () => {
  const old = { ...DEFAULT_SECURITY_PREFERENCES, biometricTransactionSigning: true };
  expect(validateSecurityPreferences(old).biometricTransactionSigning).toBe(false);
  expect(validateSecurityPreferences({
    ...old, reviewedSigningEnrollmentReceipt: 'a'.repeat(64),
  })).toMatchObject({ biometricTransactionSigning: true, reviewedSigningEnrollmentReceipt: 'a'.repeat(64) });
});

it('simulates loss before the consent save: the rebooted wallet sees no signing permission', async () => {
  const repository = new InMemoryAccountSignerRepository();
  repository.createSigner({
    id: 's', kind: 'protected-software', publicKey: 'fixture', envelopeJson: 'fixture-envelope',
    createdAt: new Date(), updatedAt: new Date(),
  });
  let durable: unknown = DEFAULT_SECURITY_PREFERENCES;
  let failSave = true;
  const native = jest.fn(async () => 'a'.repeat(64));
  const deps = {
    repository,
    sdk: { verifyProtectedSignerPassphrase: async () => true } as unknown as FresnicaSdkPort,
    store: { load: () => durable, save: (value: unknown) => {
      if (failSave) throw new Error('simulated interruption');
      durable = value;
    } },
    assertOpen: () => {},
    getAccess: () => ({ foreground: true, locked: false }),
    developerMode: () => false,
    applyScreenProtection: async () => {},
    enrollReviewedSigning: native,
  };
  const signal = new AbortController().signal;
  const first = createSecuritySettings(deps);
  await expect(first.update({ biometricTransactionSigning: true }, 'fresh', signal, 'fixture')).rejects.toThrow();
  expect(native).toHaveBeenCalledTimes(1);
  first.close();
  const reopened = createSecuritySettings(deps);
  expect(reopened.getSnapshot().biometricTransactionSigning).toBe(false);
  failSave = false;
  await reopened.update({ biometricTransactionSigning: true }, 'fresh', signal, 'fixture');
  reopened.close();
  expect(createSecuritySettings(deps).getSnapshot()).toMatchObject({
    biometricTransactionSigning: true, reviewedSigningEnrollmentReceipt: 'a'.repeat(64),
  });
});

it('re-enrolls stale signing consent in one authorized save without first clearing it', async () => {
  const enroll = jest.fn(async () => 'a'.repeat(64));
  let current = true;
  const f = fixture(true, enroll, async () => current);
  const signal = new AbortController().signal;
  await f.settings.update({ biometricTransactionSigning: true }, 'fresh', signal, 'fixture');
  expect(await f.settings.isReviewedSigningCurrent()).toBe(true);
  current = false;
  expect(await f.settings.isReviewedSigningCurrent()).toBe(false);
  enroll.mockResolvedValueOnce('b'.repeat(64));
  await f.settings.update({ biometricTransactionSigning: true }, 'fresh', signal, 'fixture');
  expect(enroll).toHaveBeenCalledTimes(2);
  expect(f.settings.getSnapshot().reviewedSigningEnrollmentReceipt).toBe('b'.repeat(64));
});

it('revokes consent without a native receipt read and stays off after the native receipt recovers', async () => {
  const enroll = jest.fn(async () => 'a'.repeat(64));
  const readCurrent = jest.fn(async () => false);
  const f = fixture(true, enroll, readCurrent);
  const signal = new AbortController().signal;
  await f.settings.update({ biometricTransactionSigning: true }, 'fresh', signal, 'fixture');
  expect(await f.settings.isReviewedSigningCurrent()).toBe(false);
  expect(f.settings.getSnapshot().biometricTransactionSigning).toBe(true);
  readCurrent.mockClear();
  await f.settings.update({ biometricTransactionSigning: false }, 'fresh', signal);
  readCurrent.mockResolvedValue(true);
  expect(await f.settings.isReviewedSigningCurrent()).toBe(false);
  expect(readCurrent).not.toHaveBeenCalled();
  expect(f.settings.getSnapshot().reviewedSigningEnrollmentReceipt).toBeUndefined();
});


it('updates ordinary settings without wallet credentials and cannot forge transaction signing consent', async () => {
  const f = fixture();
  const signal = new AbortController().signal;
  await f.settings.updatePreference({ backgroundTimeoutMs: 60000 }, signal);
  expect(f.settings.getSnapshot().backgroundTimeoutMs).toBe(60000);
  expect(f.verify).not.toHaveBeenCalled();
  const forged = { biometricTransactionSigning: true } as unknown as Parameters<typeof f.settings.updatePreference>[0];
  await expect(f.settings.updatePreference(forged, signal)).rejects.toThrow('invalid-security-preference-patch');
  expect(f.settings.getSnapshot().biometricTransactionSigning).not.toBe(true);
  await expect(f.settings.updatePreference({ screenCaptureProtection: false }, signal)).rejects.toThrow('developer-mode-required');
});

it('uses the system prompt, never a wallet passphrase, when biometric unlock is turned back on', async () => {
  const deviceAuth = { canAuthenticate: jest.fn(async () => true), authenticate: jest.fn(async () => true), cancel: jest.fn() };
  const sdk = { verifyProtectedSignerPassphrase: jest.fn() } as unknown as FresnicaSdkPort;
  const settings = createSecuritySettings({
    sdk,
    deviceAuth,
    repository: new InMemoryAccountSignerRepository(),
    store: { load: () => ({ ...DEFAULT_SECURITY_PREFERENCES, biometricUnlock: false }), save: jest.fn() },
    assertOpen: () => {},
    getAccess: () => ({ foreground: true, locked: false }),
    developerMode: () => false,
    applyScreenProtection: async () => {},
  });
  const signal = new AbortController().signal;
  deviceAuth.authenticate.mockResolvedValueOnce(false);
  await expect(settings.updatePreference({ biometricUnlock: true }, signal, { reason: 'Enable', cancelLabel: 'Cancel' })).rejects.toThrow();
  expect(settings.getSnapshot().biometricUnlock).toBe(false);
  await settings.updatePreference({ biometricUnlock: true }, signal, { reason: 'Enable', cancelLabel: 'Cancel' });
  expect(settings.getSnapshot().biometricUnlock).toBe(true);
  expect(deviceAuth.authenticate).toHaveBeenLastCalledWith('Enable', 'Cancel');
  expect(sdk.verifyProtectedSignerPassphrase).not.toHaveBeenCalled();
});
