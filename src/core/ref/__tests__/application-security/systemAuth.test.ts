// Migrated verbatim from ref-mobile/src/capabilities/application-security/__tests__/systemAuth.test.ts
import "nsh/test";
import { expect, it, describe, jest } from "../jestShim";
import type { FresnicaSdkPort } from '../../capabilities/ports/FresnicaSdkPort';
import { InMemoryAccountSignerRepository } from '../../platform/persistence/memory/InMemoryAccountSignerRepository';
import type { SignerRecord } from '../../capabilities/signer/types';
import { disableSystemAuth, enableSystemAuth, enrollReviewedSigning, getSystemAuthStatus, isReviewedSigningConsentCurrent } from '../../capabilities/application-security/systemAuth';

const now = new Date('2026-08-31T00:00:00.000Z');

function protectedSigner(id: string): SignerRecord {
  return {
    id,
    publicKey: `G${id}`,
    kind: 'protected-software',
    envelopeJson: `{${id}-envelope}`,
    createdAt: now,
    updatedAt: now,
  };
}

function createDependencies(input?: {
  available?: boolean;
  domainInitialized?: boolean;
  enrolled?: readonly (readonly [string, string])[];
  registrationFailures?: readonly string[];
}) {
  const repository = new InMemoryAccountSignerRepository();
  const enrolled = new Map(input?.enrolled ?? []);
  let domainInitialized = input?.domainInitialized ?? false;
  const registrationFailures = new Set(input?.registrationFailures ?? []);

  const sdk = {
    canUseSystemAuth: jest.fn().mockResolvedValue(input?.available ?? true),
    hasSystemAuthDomain: jest.fn(async () => domainInitialized),
    initializeSystemAuth: jest.fn(async () => {
      domainInitialized = true;
      return true;
    }),
    hasSignerSystemAuth: jest.fn(async (envelopeJson: string, publicKey: string) => enrolled.get(publicKey) === envelopeJson),
    registerSignerSystemAuth: jest.fn(async ({ expectedSignerPublicKey, envelopeJson }: { expectedSignerPublicKey: string; envelopeJson: string }) => {
      if (registrationFailures.has(expectedSignerPublicKey)) {
        throw new Error('invalid-passphrase');
      }
      enrolled.set(expectedSignerPublicKey, envelopeJson);
      return true;
    }),
    removeSystemAuthDomain: jest.fn(async () => {
      domainInitialized = false;
      enrolled.clear();
      return true;
    }),
  } as unknown as jest.Mocked<FresnicaSdkPort>;

  return { repository, sdk, dependencies: { repository, sdk } };
}

describe('application System Auth', () => {
  it('reports device/domain/signer enrollment status', async () => {
    const { repository, dependencies } = createDependencies({
      domainInitialized: true,
      enrolled: [['Gsigner-a', '{signer-a-envelope}']],
    });
    repository.createSigner(protectedSigner('signer-a'));
    repository.createSigner(protectedSigner('signer-b'));

    await expect(getSystemAuthStatus(dependencies)).resolves.toEqual({
      available: true,
      domainInitialized: true,
      protectedSignerCount: 2,
      enrolledSignerCount: 1,
    });
  });

  it('does not count a stale or legacy registration for the same signer key', async () => {
    const { repository, sdk, dependencies } = createDependencies({
      domainInitialized: true,
      enrolled: [['Gsigner-a', '{previous-envelope}']],
    });
    const signer = protectedSigner('signer-a');
    repository.createSigner(signer);
    await expect(getSystemAuthStatus(dependencies)).resolves.toMatchObject({ enrolledSignerCount: 0 });
    expect(sdk.hasSignerSystemAuth).toHaveBeenCalledWith(signer.envelopeJson, signer.publicKey);
    expect(sdk.registerSignerSystemAuth).not.toHaveBeenCalled();
  });

  it('initializes the device domain once and registers every protected signer', async () => {
    const { repository, sdk, dependencies } = createDependencies();
    repository.createSigner(protectedSigner('signer-a'));
    repository.createSigner(protectedSigner('signer-b'));

    const result = await enableSystemAuth(dependencies, {
      appPassphrase: 'a strong app passphrase',
      reason: 'Enable Fresnica System Auth',
    });

    expect(sdk.initializeSystemAuth).toHaveBeenCalledTimes(1);
    expect(sdk.registerSignerSystemAuth).toHaveBeenCalledTimes(2);
    expect(result.failedSignerPublicKeys).toEqual([]);
    expect(result.status.enrolledSignerCount).toBe(2);
  });

  it('does not enroll pending recovery drafts in the native domain', async () => {
    const { repository, sdk, dependencies } = createDependencies();
    repository.createSigner(protectedSigner('usable'));
    repository.createSigner({ ...protectedSigner('draft'), recoveryKind: 'mnemonic', backupState: 'pending' });
    await enableSystemAuth(dependencies, { appPassphrase: 'current App Passphrase', reason: 'Settings' });
    expect(sdk.registerSignerSystemAuth).toHaveBeenCalledTimes(1);
    expect(sdk.registerSignerSystemAuth).toHaveBeenCalledWith(expect.objectContaining({ expectedSignerPublicKey: 'Gusable' }));
  });

  it('removes a newly initialized empty domain and surfaces the registration error', async () => {
    const { repository, sdk, dependencies } = createDependencies({
      registrationFailures: ['Gsigner-a', 'Gsigner-b'],
    });
    repository.createSigner(protectedSigner('signer-a'));
    repository.createSigner(protectedSigner('signer-b'));

    await expect(
      enableSystemAuth(dependencies, {
        appPassphrase: 'wrong app passphrase',
        reason: 'Enable Fresnica System Auth',
      }),
    ).rejects.toThrow('invalid-passphrase');

    expect(sdk.removeSystemAuthDomain).toHaveBeenCalledTimes(1);
  });

  it('keeps partial registration failures visible and retryable', async () => {
    const { repository, dependencies } = createDependencies({
      domainInitialized: true,
      registrationFailures: ['Gsigner-b'],
    });
    repository.createSigner(protectedSigner('signer-a'));
    repository.createSigner(protectedSigner('signer-b'));

    const result = await enableSystemAuth(dependencies, {
      appPassphrase: 'a strong app passphrase',
      reason: 'Enable Fresnica System Auth',
    });

    expect(result.failedSignerPublicKeys).toEqual(['Gsigner-b']);
    expect(result.status.enrolledSignerCount).toBe(1);
  });

  it('fails closed when System Auth is unavailable', async () => {
    const { repository, sdk, dependencies } = createDependencies({ available: false });
    repository.createSigner(protectedSigner('signer-a'));

    await expect(
      enableSystemAuth(dependencies, {
        appPassphrase: 'a strong app passphrase',
        reason: 'Enable Fresnica System Auth',
      }),
    ).rejects.toThrow('system-auth-unavailable');
    expect(sdk.initializeSystemAuth).not.toHaveBeenCalled();
  });

  it('removes the whole device domain when disabled', async () => {
    const { repository, sdk, dependencies } = createDependencies({
      domainInitialized: true,
      enrolled: [['Gsigner-a', '{signer-a-envelope}']],
    });
    repository.createSigner(protectedSigner('signer-a'));

    await expect(disableSystemAuth(dependencies)).resolves.toEqual({
      available: true,
      domainInitialized: false,
      protectedSignerCount: 1,
      enrolledSignerCount: 0,
    });
    expect(sdk.removeSystemAuthDomain).toHaveBeenCalledTimes(1);
  });

  it('does not report System Auth as disabled when native domain removal fails', async () => {
    const {repository, sdk, dependencies} = createDependencies({
      domainInitialized: true,
      enrolled: [['Gsigner-a', '{signer-a-envelope}']],
    });
    repository.createSigner(protectedSigner('signer-a'));
    sdk.removeSystemAuthDomain.mockRejectedValueOnce(new Error('native-remove-failed'));

    await expect(disableSystemAuth(dependencies)).rejects.toThrow('native-remove-failed');
    expect(sdk.removeSystemAuthDomain).toHaveBeenCalledTimes(1);
    await expect(getSystemAuthStatus(dependencies)).resolves.toMatchObject({
      domainInitialized: true,
      enrolledSignerCount: 1,
    });
  });

});

describe('explicit reviewed-signing enrollment', () => {
  const receipt = 'a'.repeat(64);
  const readReceipt = async () => receipt;
  const input = { appPassphrase: 'synthetic App Passphrase', reason: 'Enable reviewed transaction signing' };

  it('registers both exact envelopes in one native call with no single-row fallback', async () => {
    const f = createDependencies({ domainInitialized: true });
    f.repository.createSigner(protectedSigner('a'));
    f.repository.createSigner(protectedSigner('b'));
    const batch = jest.fn(async () => true);
    await expect(enrollReviewedSigning(f.dependencies, input, () => {}, batch, readReceipt)).resolves.toBe(receipt);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch).toHaveBeenCalledWith([
      { expectedSignerPublicKey: 'Ga', envelopeJson: '{a-envelope}' },
      { expectedSignerPublicKey: 'Gb', envelopeJson: '{b-envelope}' },
    ], input.appPassphrase);
    expect(f.sdk.registerSignerSystemAuth).not.toHaveBeenCalled();
  });

  it('preserves the existing domain on failed or cancelled native batch enrollment', async () => {
    const f = createDependencies({ domainInitialized: true, enrolled: [['Ga', '{prior}']] });
    f.repository.createSigner(protectedSigner('a'));
    f.repository.createSigner(protectedSigner('b'));
    const failure = Object.assign(new Error('native batch retired'), { code: 'user-cancel' });
    const batch = jest.fn().mockRejectedValue(failure);
    await expect(enrollReviewedSigning(f.dependencies, input, () => {}, batch, readReceipt)).rejects.toBe(failure);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(f.sdk.registerSignerSystemAuth).not.toHaveBeenCalled();
    expect(f.sdk.removeSystemAuthDomain).not.toHaveBeenCalled();
    await expect(f.sdk.hasSignerSystemAuth('{prior}', 'Ga')).resolves.toBe(true);
  });

  it('does not recreate an unavailable domain from reviewed signing enrollment', async () => {
    const f = createDependencies();
    f.repository.createSigner(protectedSigner('a'));
    const batch = jest.fn();
    await expect(enrollReviewedSigning(f.dependencies, input, () => {}, batch, readReceipt)).rejects.toThrow('system-auth-not-enrolled');
    expect(f.sdk.initializeSystemAuth).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
  });

  it.each([true, false])('only a guarded native first enrollment can initialize the domain: %s', async fresh => {
    const f = createDependencies();
    f.repository.createSigner(protectedSigner('a'));
    const guardedInitialize = jest.fn(async () => fresh);
    const batch = jest.fn(async () => true);
    const request = enrollReviewedSigning(f.dependencies, input, () => {}, batch, readReceipt, guardedInitialize);
    if (fresh) {
      await expect(request).resolves.toBe(receipt);
      expect(batch).toHaveBeenCalledTimes(1);
    } else {
      await expect(request).rejects.toThrow('system-auth-not-enrolled');
      expect(batch).not.toHaveBeenCalled();
    }
    expect(guardedInitialize).toHaveBeenCalledWith(input.reason);
    expect(f.sdk.initializeSystemAuth).not.toHaveBeenCalled();
    expect(f.sdk.removeSystemAuthDomain).not.toHaveBeenCalled();
  });

  it('does not grant consent if the account inventory changes during a native batch', async () => {
    const f = createDependencies({ domainInitialized: true });
    f.repository.createSigner(protectedSigner('before'));
    const batch = jest.fn(async () => {
      f.repository.createSigner(protectedSigner('after'));
      return true;
    });
    await expect(enrollReviewedSigning(f.dependencies, input, () => {}, batch, readReceipt)).rejects.toThrow('authorization-context-changed');
    expect(batch).toHaveBeenCalledTimes(1);
  });
});

it('a native enrollment on disk does not grant consent after a cold start', async () => {
  const f = createDependencies({ domainInitialized: true });
  f.repository.createSigner(protectedSigner('a'));
  const receipt = 'a'.repeat(64);
  const native = jest.fn(async () => receipt);
  await expect(isReviewedSigningConsentCurrent(f.repository, () => undefined, native)).resolves.toBe(false);
  expect(native).not.toHaveBeenCalled();
  await expect(isReviewedSigningConsentCurrent(f.repository, () => receipt, native)).resolves.toBe(true);
  native.mockResolvedValueOnce('b'.repeat(64));
  await expect(isReviewedSigningConsentCurrent(f.repository, () => receipt, native)).resolves.toBe(false);
});

it('rejects a prior receipt if the inventory changes while reading the native receipt', async () => {
  const f = createDependencies({ domainInitialized: true });
  f.repository.createSigner(protectedSigner('a'));
  const receipt = 'a'.repeat(64);
  const native = jest.fn(async () => {
    f.repository.createSigner(protectedSigner('b'));
    return receipt;
  });
  await expect(isReviewedSigningConsentCurrent(f.repository, () => receipt, native)).resolves.toBe(false);
});
