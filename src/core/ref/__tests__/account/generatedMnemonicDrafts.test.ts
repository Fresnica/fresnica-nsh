import { describe, expect, it, jest } from "../jestShim";
import { InMemoryAccountSignerRepository } from '../../platform/persistence/memory/InMemoryAccountSignerRepository';
import type { FresnicaSdkPort } from '../../capabilities/ports/FresnicaSdkPort';
import type {
  AccountIdentity,
  GeneratedSigner,
  GenerateMnemonicInput,
  VerifyProtectedSignerPassphraseInput,
} from '../../capabilities/ports/fresnicaTypes';
import {
  commitGeneratedMnemonicDraft,
  prepareGeneratedMnemonicDrafts,
  refreshGeneratedMnemonicDraft,
  type ProvisionAccountDependencies,
} from '../../capabilities/account/provisionAccount';

const networkId = 'stellar-testnet';
const passphrase = 'synthetic test-only wallet passphrase';
const now = new Date('2026-08-28T00:00:00.000Z');
const input = { networkId, label: '  New wallet  ', appPassphrase: passphrase, confirmAppPassphrase: passphrase };
const current = () => undefined;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function makeFixture() {
  const repository = new InMemoryAccountSignerRepository();
  const create = jest.spyOn(repository, 'createAccountWithSigner');
  let generation = 0;
  const makeGenerated = (request: GenerateMnemonicInput): GeneratedSigner => {
    const id = ++generation;
    return {
      mnemonic: Array.from({ length: request.strength === 256 ? 24 : 12 }, (_, index) => `fixture${id}word${index}`).join(' '),
      signer: { signerPublicKey: `GTEST${id}`, envelopeJson: `encrypted-fixture-${id}` },
      language: request.language,
      index: request.index,
    };
  };
  const sdk = {
    generateMnemonic: jest.fn(async (request: GenerateMnemonicInput) => makeGenerated(request)),
    parseAccount: jest.fn(async (address: string): Promise<AccountIdentity> => ({ address, kind: 'classic' })),
    verifyProtectedSignerPassphrase: jest.fn(async (request: VerifyProtectedSignerPassphraseInput) =>
      request.appPassphrase === passphrase),
  };
  let nextId = 0;
  const deps: ProvisionAccountDependencies = {
    sdk: sdk as unknown as FresnicaSdkPort,
    repository,
    createId: kind => `new-${kind}-${++nextId}`,
    now: () => now,
  };
  const prepare = () => prepareGeneratedMnemonicDrafts(deps, input, current);
  const seed = (backupState: 'confirmed' | 'pending' = 'confirmed', address = 'GEXISTING') => {
    const account = {
      id: 'existing-account', address, identityKind: 'classic' as const,
      networkId, label: 'Existing', sortOrder: 0, hidden: false, createdAt: now, updatedAt: now,
    };
    const signer = {
      id: 'existing-signer', publicKey: account.address, kind: 'protected-software' as const,
      recoveryKind: 'mnemonic' as const, backupState, envelopeJson: 'existing-fixture', createdAt: now, updatedAt: now,
    };
    repository.createAccountWithSigner({ account, signer, attachedAt: now });
    create.mockClear();
    return { account, signer };
  };
  return { create, deps, makeGenerated, prepare, repository, sdk, seed };
}

describe('transient generated mnemonic drafts', () => {
  it('prepares each language and length after one existing-wallet authorization without writing records', async () => {
    const { create, prepare, seed, sdk, repository } = makeFixture();
    const { account, signer } = seed();
    const drafts = await prepare();
    expect(sdk.verifyProtectedSignerPassphrase).toHaveBeenCalledTimes(1);
    expect(sdk.verifyProtectedSignerPassphrase).toHaveBeenCalledWith({
      expectedSignerPublicKey: signer.publicKey, envelopeJson: signer.envelopeJson, appPassphrase: passphrase,
    });
    const languages = ['english', 'chinese_simplified', 'chinese_traditional'] as const;
    expect(sdk.generateMnemonic.mock.calls.map(([request]) => request)).toEqual(
      languages.flatMap(language => [256, 128].map(strength => ({
        strength, language, index: 0, appPassphrase: passphrase, mnemonicPassphrase: '',
      }))),
    );
    expect(new Set(languages.flatMap(language => [
      drafts[language]['24'].mnemonic, drafts[language]['12'].mnemonic,
    ])).size).toBe(6);
    expect(Object.keys(drafts.english['24'])).toEqual(['mnemonic']);
    expect(Object.keys(drafts.english['12'])).toEqual(['mnemonic']);
    expect(Object.isFrozen(drafts.english['24'])).toBe(true);
    expect(drafts.english['24'].mnemonic.split(' ')).toHaveLength(24);
    expect(drafts.english['12'].mnemonic.split(' ')).toHaveLength(12);
    expect(drafts.english['24'].mnemonic).not.toBe(drafts.english['12'].mnemonic);
    expect(create).not.toHaveBeenCalled();
    expect(repository.listAccounts()).toEqual([account]);
    expect(repository.listSigners()).toEqual([signer]);
  });

  it('atomically commits only the selected envelope as usable when Verify later is chosen', async () => {
    const { create, deps, prepare, repository, seed } = makeFixture();
    seed();
    const drafts = await prepare();
    const saved = await commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current, 'deferred');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      signer: expect.objectContaining({ publicKey: 'GTEST2', envelopeJson: 'encrypted-fixture-2', backupState: 'deferred' }),
    }));
    expect(repository.getSigner(saved.signer.id)?.backupState).toBe('deferred');
    expect(repository.listSigners().some(signer => signer.publicKey === 'GTEST1')).toBe(false);
  });

  it.each(['confirmed', 'deferred'] as const)('saves a new %s account without touching an older unfinished draft', async backupState => {
    const { create, deps, prepare, repository, seed } = makeFixture();
    const { account, signer } = seed();
    const oldAccount = { ...account, id: 'old-draft', address: 'GOLD', sortOrder: 1 };
    const oldSigner = { ...signer, id: 'old-draft-signer', publicKey: oldAccount.address,
      backupState: 'pending' as const };
    repository.createAccountWithSigner({ account: oldAccount, signer: oldSigner, attachedAt: now });
    create.mockClear();

    const drafts = await prepare();
    expect(create).not.toHaveBeenCalled();
    const saved = await commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current, backupState);
    expect(repository.getSigner(saved.signer.id)).toMatchObject({ publicKey: 'GTEST2', backupState });
    expect(repository.getSigner(oldSigner.id)).toEqual(oldSigner);
    expect(repository.getAccount(oldAccount.id)).toEqual(oldAccount);
    expect(repository.listSigners().filter(item => item.backupState === 'pending')).toEqual([oldSigner]);
  });

  it('regenerates only the selected language and length and commits its new encrypted signer', async () => {
    const { create, deps, prepare, sdk } = makeFixture();
    const drafts = await prepare();
    const old = drafts.chinese_traditional['12'];
    const refreshed = await refreshGeneratedMnemonicDraft(deps, old, passphrase, current);
    expect(sdk.generateMnemonic).toHaveBeenLastCalledWith(expect.objectContaining({
      language: 'chinese_traditional', strength: 128,
    }));
    expect(sdk.verifyProtectedSignerPassphrase).toHaveBeenCalledWith(expect.objectContaining({
      expectedSignerPublicKey: 'GTEST6', envelopeJson: 'encrypted-fixture-6',
    }));
    await expect(commitGeneratedMnemonicDraft(deps, old, networkId, current))
      .rejects.toThrow('mnemonic-draft-no-longer-current');
    expect(create).not.toHaveBeenCalled();
    await expect(commitGeneratedMnemonicDraft(deps, refreshed, networkId, current)).resolves.toMatchObject({
      signer: { publicKey: 'GTEST7', envelopeJson: 'encrypted-fixture-7' },
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('rejects a different language from the SDK without retiring the original selected draft', async () => {
    const { create, deps, makeGenerated, prepare, sdk } = makeFixture();
    const drafts = await prepare();
    const traditional = drafts.chinese_traditional['12'];
    sdk.generateMnemonic.mockImplementationOnce(async request => ({
      ...makeGenerated(request), language: 'chinese_simplified',
    }));
    await expect(refreshGeneratedMnemonicDraft(deps, traditional, passphrase, current))
      .rejects.toThrow('mnemonic-draft-invalid-sdk-result');
    expect(create).not.toHaveBeenCalled();
    await expect(commitGeneratedMnemonicDraft(deps, traditional, networkId, current)).resolves.toMatchObject({
      signer: { publicKey: 'GTEST6' },
    });
  });

  it('commits only the exact current first-wallet draft as deferred when the user skips verification', async () => {
    const { create, deps, prepare, repository } = makeFixture();
    const drafts = await prepare();
    expect(repository.listSigners()).toEqual([]);
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['24'], networkId, current, 'deferred'))
      .resolves.toMatchObject({ signer: {
        publicKey: 'GTEST1', envelopeJson: 'encrypted-fixture-1', backupState: 'deferred',
      } });
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current, 'deferred'))
      .rejects.toThrow('mnemonic-draft-no-longer-current');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('requires the first-wallet passphrase confirmation before any draft generation', async () => {
    const { create, deps, sdk } = makeFixture();
    await expect(prepareGeneratedMnemonicDrafts(deps, {
      ...input, confirmAppPassphrase: 'not the same',
    }, current)).rejects.toThrow('app-passphrase-confirmation-mismatch');
    expect(sdk.generateMnemonic).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('refreshes only the selected first-wallet draft using the exact encrypted signer and keeps the sibling eligible', async () => {
    const { create, deps, prepare, sdk, repository } = makeFixture();
    const drafts = await prepare();
    const refreshed = await refreshGeneratedMnemonicDraft(deps, drafts.english['12'], passphrase, current);
    expect(sdk.verifyProtectedSignerPassphrase).toHaveBeenCalledTimes(1);
    expect(sdk.verifyProtectedSignerPassphrase).toHaveBeenCalledWith({
      expectedSignerPublicKey: 'GTEST2', envelopeJson: 'encrypted-fixture-2', appPassphrase: passphrase,
    });
    expect(sdk.generateMnemonic.mock.calls.map(([request]) => request.strength)).toEqual([256, 128, 256, 128, 256, 128, 128]);
    expect(refreshed.mnemonic).not.toBe(drafts.english['12'].mnemonic);
    expect(create).not.toHaveBeenCalled();
    expect(repository.listSigners()).toEqual([]);
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current)).rejects.toThrow(
      'mnemonic-draft-no-longer-current',
    );
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['24'], networkId, current)).resolves.toMatchObject({
      account: { networkId, address: 'GTEST1', label: 'New wallet', hidden: false },
      signer: { publicKey: 'GTEST1', envelopeJson: 'encrypted-fixture-1', backupState: 'pending' },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(repository.listSigners().map(signer => signer.publicKey)).toEqual(['GTEST1']);
    await expect(commitGeneratedMnemonicDraft(deps, refreshed, networkId, current)).rejects.toThrow(
      'mnemonic-draft-no-longer-current',
    );
  });

  it('does not invalidate either draft when regeneration fails or the passphrase is incorrect', async () => {
    const { create, deps, prepare, sdk } = makeFixture();
    const drafts = await prepare();
    await expect(refreshGeneratedMnemonicDraft(deps, drafts.english['12'], 'wrong credential', current)).rejects.toThrow('invalid-passcode');
    expect(sdk.generateMnemonic).toHaveBeenCalledTimes(6);
    sdk.generateMnemonic.mockRejectedValueOnce(new Error('fixture-sdk-failure'));
    await expect(refreshGeneratedMnemonicDraft(deps, drafts.english['12'], passphrase, current)).rejects.toThrow('fixture-sdk-failure');
    expect(create).not.toHaveBeenCalled();
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current))
      .resolves.toMatchObject({ signer: { publicKey: 'GTEST2', backupState: 'pending' } });
  });

  it('rejects a cancelled refresh after the SDK returns and can still commit the original draft', async () => {
    const { create, deps, prepare, sdk } = makeFixture();
    const drafts = await prepare();
    const started = deferred<true>();
    const generated = deferred<GeneratedSigner>();
    sdk.generateMnemonic.mockImplementationOnce(() => { started.resolve(true); return generated.promise; });
    let routeActive = true;
    const refreshing = refreshGeneratedMnemonicDraft(deps, drafts.english['24'], passphrase, () => {
      if (!routeActive) throw new Error('route-retired');
    });
    await started.promise;
    routeActive = false;
    generated.resolve({
      mnemonic: Array.from({ length: 24 }, () => 'synthetic').join(' '),
      signer: { signerPublicKey: 'GNEW', envelopeJson: 'encrypted-fixture-new' },
      language: 'english', index: 0,
    });
    await expect(refreshing).rejects.toThrow('route-retired');
    expect(create).not.toHaveBeenCalled();
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['24'], networkId, current)).resolves.toMatchObject({
      signer: { publicKey: 'GTEST1' },
    });
  });

  it('rejects both a different repository/scope and a copied draft object', async () => {
    const { create, deps, prepare } = makeFixture();
    const drafts = await prepare();
    const other = makeFixture();
    await expect(commitGeneratedMnemonicDraft(other.deps, drafts.english['12'], networkId, current)).rejects.toThrow(
      'mnemonic-draft-no-longer-current',
    );
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['12'], 'stellar-mainnet', current)).rejects.toThrow(
      'mnemonic-draft-network-changed',
    );
    await expect(commitGeneratedMnemonicDraft(deps, { ...drafts.english['12'] }, networkId, current)).rejects.toThrow(
      'mnemonic-draft-no-longer-current',
    );
    expect(create).not.toHaveBeenCalled();
    expect(other.create).not.toHaveBeenCalled();
  });

  it('rejects a guarded commit retired while parsing and serializes competing commits', async () => {
    const { create, deps, prepare, sdk } = makeFixture();
    const drafts = await prepare();
    const started = deferred<true>();
    const parsed = deferred<AccountIdentity>();
    sdk.parseAccount.mockImplementationOnce(() => { started.resolve(true); return parsed.promise; });
    let routeActive = true;
    const first = commitGeneratedMnemonicDraft(deps, drafts.english['24'], networkId, () => {
      if (!routeActive) throw new Error('route-retired');
    });
    await started.promise;
    const competing = commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current);
    const rejection = expect(competing).rejects.toThrow('account-provisioning-in-progress');
    routeActive = false;
    parsed.resolve({ address: 'GTEST1', kind: 'classic' });
    await expect(first).rejects.toThrow('route-retired');
    await rejection;
    expect(create).not.toHaveBeenCalled();
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current)).resolves.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('rechecks after parsing for newer pending backups even if no protected credentials changed', async () => {
    const { create, deps, prepare, sdk, seed, repository } = makeFixture();
    const { signer } = seed();
    const drafts = await prepare();
    sdk.parseAccount.mockImplementationOnce(async address => {
      repository.setSignerBackupState(signer.id, 'pending', now);
      return { address, kind: 'classic' };
    });
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current)).rejects.toThrow(
      'pending-mnemonic-backup-exists',
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('never refreshes or commits a draft prepared under a rotated credential', async () => {
    const { create, deps, prepare, repository, sdk, seed } = makeFixture();
    const { signer } = seed();
    const drafts = await prepare();
    repository.replaceProtection([signer], [{
      id: signer.id,
      protectedSigner: { signerPublicKey: signer.publicKey, envelopeJson: 'rotated-fixture' },
    }], now);
    await expect(refreshGeneratedMnemonicDraft(deps, drafts.english['24'], passphrase, current)).rejects.toThrow(
      'mnemonic-draft-wallet-records-changed',
    );
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current)).rejects.toThrow(
      'mnemonic-draft-wallet-records-changed',
    );
    expect(sdk.generateMnemonic).toHaveBeenCalledTimes(6);
    expect(create).not.toHaveBeenCalled();
  });

  it('rechecks attachment and account drift after regeneration authorization', async () => {
    const { create, deps, prepare, repository, sdk, seed } = makeFixture();
    const { account } = seed();
    const drafts = await prepare();
    sdk.verifyProtectedSignerPassphrase.mockImplementationOnce(async () => {
      repository.setAccountLabel(account.id, 'Changed', now);
      return true;
    });
    await expect(refreshGeneratedMnemonicDraft(deps, drafts.english['12'], passphrase, current)).rejects.toThrow(
      'mnemonic-draft-wallet-records-changed',
    );
    expect(sdk.generateMnemonic).toHaveBeenCalledTimes(6);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not turn duplicate account identities or mismatched parsed identities into writes or watch-only upgrades', async () => {
    const { create, deps, prepare, repository, sdk, seed } = makeFixture();
    seed('confirmed', 'GTEST2');
    const drafts = await prepare();
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['12'], networkId, current)).rejects.toThrow(
      'duplicate-account-identity',
    );
    expect(repository.listAccounts()).toHaveLength(1);
    sdk.parseAccount.mockResolvedValueOnce({ address: 'GWRONG', kind: 'classic' });
    await expect(commitGeneratedMnemonicDraft(deps, drafts.english['24'], networkId, current)).rejects.toThrow(
      'mnemonic-address-mismatch',
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(repository.listSigners()).toHaveLength(1);
  });

  it('does not overwrite an existing record when a local ID factory collides', async () => {
    const { create, deps, prepare, repository, seed } = makeFixture();
    const { account, signer } = seed();
    const drafts = await prepare();
    const colliding = { ...deps, createId: (kind: string) => `existing-${kind}` };
    await expect(commitGeneratedMnemonicDraft(colliding, drafts.english['12'], networkId, current)).rejects.toThrow(
      'mnemonic-draft-record-id-conflict',
    );
    expect(create).not.toHaveBeenCalled();
    expect(repository.listAccounts()).toEqual([account]);
    expect(repository.listSigners()).toEqual([signer]);
  });

  it('does not return partial drafts or replace an active cohort if the SDK returns inconsistent draft identity', async () => {
    const { create, deps, makeGenerated, prepare, sdk } = makeFixture();
    const original = await prepare();
    sdk.generateMnemonic
      .mockImplementationOnce(async request => ({ ...makeGenerated(request), signer: { signerPublicKey: 'GDUP', envelopeJson: 'fixture-a' } }))
      .mockImplementationOnce(async request => ({ ...makeGenerated(request), signer: { signerPublicKey: 'GDUP', envelopeJson: 'fixture-b' } }));
    await expect(prepare()).rejects.toThrow('mnemonic-draft-duplicate-signer');
    expect(create).not.toHaveBeenCalled();
    await expect(commitGeneratedMnemonicDraft(deps, original.english['12'], networkId, current)).resolves.toMatchObject({
      signer: { publicKey: 'GTEST2' },
    });
  });
});
