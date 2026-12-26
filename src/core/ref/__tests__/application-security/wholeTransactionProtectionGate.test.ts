// Migrated verbatim from ref-mobile/src/capabilities/application-security/__tests__/wholeTransactionProtectionGate.test.ts
import "nsh/test";
import { expect, it, describe, jest } from "../jestShim";
import type { FresnicaSdkPort } from '../../capabilities/ports/FresnicaSdkPort';
import type { SignerRecord } from '../../capabilities/signer/types';
import { createWholeTransactionProtectionGate } from '../../capabilities/application-security/wholeTransactionProtectionGate';

const exact = {
  envelopeJson: '{"envelope":"original"}',
  expectedSignerPublicKey: 'GFIXTURE',
  transactionXdrBase64: 'AAAA',
  networkPassphrase: 'Test SDF Network ; September 2015',
};
const requests = {
  passphrase: { ...exact, appPassphrase: 'fixture only' },
  biometric: { ...exact, reason: 'Confirm reviewed transfer' },
};

function fixture() {
  const signer = {
    id: 'signer',
    kind: 'protected-software',
    publicKey: exact.expectedSignerPublicKey,
    envelopeJson: exact.envelopeJson,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } satisfies SignerRecord;
  const listSigners = jest.fn(() => [signer]);
  const signWithPassphrase = jest.fn(async (_: typeof requests.passphrase) => 'signed');
  const signWithSystemAuth = jest.fn(async (_: typeof requests.biometric) => 'signed');
  const native = { signWithPassphrase, signWithSystemAuth };
  const gate = createWholeTransactionProtectionGate();
  const sdk = gate.bind(native as unknown as FresnicaSdkPort, { listSigners });
  return { signer, listSigners, native, sdk, gate };
}

it('holds the lease until an exact native whole-transaction attempt settles across bound runtimes', async () => {
  const { gate, sdk, native, listSigners } = fixture();
  let ready!: (result: string) => void;
  native.signWithSystemAuth.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        ready = resolve;
      }),
  );
  const inFlight = sdk.signWithSystemAuth(requests.biometric);
  expect(native.signWithSystemAuth).toHaveBeenCalledWith(requests.biometric);
  const update = jest.fn(async () => undefined);
  const other = gate.bind(native as unknown as FresnicaSdkPort, { listSigners });
  await expect(gate.runExclusive(update)).rejects.toThrow('protection-busy');
  expect(update).not.toHaveBeenCalled();
  ready('signed');
  await expect(inFlight).resolves.toBe('signed');
  await expect(gate.runExclusive(update)).resolves.toBeUndefined();
  await expect(other.signWithPassphrase(requests.passphrase)).resolves.toBe('signed');
});

it('never invokes the native signer during protection updates and rejects an old ciphertext after commit', async () => {
  const { gate, sdk, native, signer, listSigners } = fixture();
  const newEnvelope = '{"envelope":"updated"}';
  await gate.runExclusive(async () => {
    await expect(sdk.signWithPassphrase(requests.passphrase)).rejects.toThrow('protection-busy');
    await expect(sdk.signWithSystemAuth(requests.biometric)).rejects.toThrow('protection-busy');
    listSigners.mockReturnValue([{ ...signer, envelopeJson: newEnvelope }]);
  });
  await expect(sdk.signWithPassphrase(requests.passphrase)).rejects.toThrow('signing-protection-changed');
  await expect(sdk.signWithSystemAuth(requests.biometric)).rejects.toThrow('signing-protection-changed');
  expect(native.signWithPassphrase).not.toHaveBeenCalled();
  expect(native.signWithSystemAuth).not.toHaveBeenCalled();
  await expect(sdk.signWithPassphrase({ ...requests.passphrase, envelopeJson: newEnvelope })).resolves.toBe('signed');
});

it('discards the result if the exact protected signer has changed while signing; the gate is then freed', async () => {
  const { gate, sdk, native, listSigners } = fixture();
  native.signWithPassphrase.mockImplementationOnce(async () => {
    listSigners.mockReturnValue([]);
    return 'signed';
  });
  await expect(sdk.signWithPassphrase(requests.passphrase)).rejects.toThrow('signing-protection-changed');
  await expect(gate.runExclusive(async () => 'ready')).resolves.toBe('ready');
});

it('releases the lease on cancellation and never falls through to password', async () => {
  const { gate, sdk, native } = fixture();
  native.signWithSystemAuth.mockRejectedValueOnce(new Error('system-auth-cancelled'));
  await expect(sdk.signWithSystemAuth(requests.biometric)).rejects.toThrow('system-auth-cancelled');
  expect(native.signWithPassphrase).not.toHaveBeenCalled();
  await expect(gate.runExclusive(async () => 'ready')).resolves.toBe('ready');
});

it('rejects a second biometric request until the old native prompt finishes and requires a fresh retry', async () => {
  const { sdk, gate, native, listSigners } = fixture();
  let settle!: (error: Error) => void;
  native.signWithSystemAuth.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        settle = reject;
      }),
  );
  const retired = sdk.signWithSystemAuth(requests.biometric);
  const other = gate.bind(native as unknown as FresnicaSdkPort, { listSigners });
  const newer = { ...requests.biometric, transactionXdrBase64: 'BBBB' };
  await expect(other.signWithSystemAuth(newer)).rejects.toThrow('authentication-in-progress');
  expect(native.signWithSystemAuth).toHaveBeenCalledTimes(1);
  expect(native.signWithPassphrase).not.toHaveBeenCalled();
  const retirement = expect(retired).rejects.toThrow('system-auth-cancelled');
  settle(new Error('system-auth-cancelled'));
  await retirement;
  expect(native.signWithSystemAuth).toHaveBeenCalledTimes(1);
  await expect(other.signWithSystemAuth(newer)).resolves.toBe('signed');
  expect(native.signWithSystemAuth).toHaveBeenLastCalledWith(newer);
});

it('holds one non-queued biometric lease starting with exact enrollment, including across network runtimes', async () => {
  const { native, gate, listSigners } = fixture();
  let settle!: (enrolled: boolean) => void;
  const strict = {
    signReviewedTransaction: native.signWithSystemAuth,
    hasExactEnrollment: jest.fn(
      () =>
        new Promise<boolean>(resolve => {
          settle = resolve;
        }),
    ),
  };
  const one = gate.bind(native as unknown as FresnicaSdkPort, { listSigners }, strict);
  const two = gate.bind(native as unknown as FresnicaSdkPort, { listSigners }, strict);
  const first = one.signReviewedWithStrictBiometrics!(requests.biometric, () => true);
  await expect(two.signReviewedWithStrictBiometrics!(requests.biometric, () => true)).rejects.toThrow(
    'authentication-in-progress',
  );
  await expect(gate.runExclusive(async () => {})).rejects.toThrow('protection-busy');
  expect(strict.hasExactEnrollment).toHaveBeenCalledTimes(1);
  expect(strict.hasExactEnrollment).toHaveBeenCalledWith(exact.envelopeJson, exact.expectedSignerPublicKey);
  expect(native.signWithSystemAuth).not.toHaveBeenCalled();
  settle(false);
  await expect(first).rejects.toMatchObject({ code: 'system-auth-not-enrolled' });
  expect(native.signWithSystemAuth).not.toHaveBeenCalled();
  await expect(gate.runExclusive(async () => 'ready')).resolves.toBe('ready');
});

const identity = { expectedSignerPublicKey: exact.expectedSignerPublicKey, envelopeJson: exact.envelopeJson };
const message = { ...identity, appPassphrase: 'fixture only', message: 'fixture message' };
const authorization = {
  ...identity,
  appPassphrase: 'fixture only',
  authorizationEntryXdrBase64: 'entry fixture',
  networkPassphrase: exact.networkPassphrase,
};
const messageAuth = { ...identity, message: 'fixture message', reason: 'Review message' };
const detachedMethods = [
  {
    method: 'signMessageWithPassphrase',
    input: message,
    invoke: (sdk: FresnicaSdkPort) => sdk.signMessageWithPassphrase(message),
  },
  {
    method: 'signSorobanAuthorizationWithPassphrase',
    input: authorization,
    invoke: (sdk: FresnicaSdkPort) => sdk.signSorobanAuthorizationWithPassphrase!(authorization),
  },
  {
    method: 'signMessageWithSystemAuth',
    input: messageAuth,
    invoke: (sdk: FresnicaSdkPort) => sdk.signMessageWithSystemAuth(messageAuth),
  },
] as const;

describe.each(detachedMethods)('$method shares the protection-update lease', ({ method, input, invoke }) => {
  function detachedFixture() {
    const { gate, native: whole, listSigners } = fixture();
    const methodSpy = jest.fn(async (_: unknown) => 'domain-specific-result');
    const native = { ...whole, [method]: methodSpy } as unknown as FresnicaSdkPort;
    return { gate, listSigners, whole, methodSpy, sdk: gate.bind(native, { listSigners }) };
  }

  it('pins the current signer on both sides of the exact, domain-specific call and blocks protection changes', async () => {
    const { gate, sdk, listSigners, whole, methodSpy } = detachedFixture();
    let finish!: (result: string) => void;
    methodSpy.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const signing = invoke(sdk);
    expect(methodSpy).toHaveBeenCalledWith(input);
    expect(whole.signWithPassphrase).not.toHaveBeenCalled();
    expect(whole.signWithSystemAuth).not.toHaveBeenCalled();
    const update = jest.fn(async () => {});
    await expect(gate.runExclusive(update)).rejects.toThrow('protection-busy');
    expect(update).not.toHaveBeenCalled();
    listSigners.mockReturnValue([]);
    finish('stale');
    await expect(signing).rejects.toThrow('signing-protection-changed');
    await expect(gate.runExclusive(update)).resolves.toBeUndefined();
    await expect(invoke(sdk)).rejects.toThrow('signing-protection-changed');
    expect(methodSpy).toHaveBeenCalledTimes(1);
  });

  it('cannot start during rotation/enrollment; releases on native rejection and allows a fresh request', async () => {
    const { gate, sdk, methodSpy } = detachedFixture();
    await gate.runExclusive(async () => {
      await expect(invoke(sdk)).rejects.toThrow('protection-busy');
    });
    expect(methodSpy).not.toHaveBeenCalled();
    methodSpy.mockRejectedValueOnce(new Error('cancelled'));
    await expect(invoke(sdk)).rejects.toThrow('cancelled');
    await expect(gate.runExclusive(async () => {})).resolves.toBeUndefined();
    await expect(invoke(sdk)).resolves.toBe('domain-specific-result');
  });
});

it('does not synthesize independent authorization capabilities on adapters that lack them', () => {
  expect(fixture().sdk.signSorobanAuthorizationWithPassphrase).toBeUndefined();
});

it('does not open a second system prompt in the other domain while a message prompt is pending', async () => {
  const { gate, native, listSigners } = fixture();
  let finish!: (value: string) => void;
  const adapter = {
    ...native,
    signMessageWithSystemAuth: () =>
      new Promise<string>(resolve => {
        finish = resolve;
      }),
  };
  const sdk = gate.bind(adapter as unknown as FresnicaSdkPort, { listSigners });
  const pending = sdk.signMessageWithSystemAuth(messageAuth);
  await expect(sdk.signWithSystemAuth(requests.biometric)).rejects.toThrow('authentication-in-progress');
  expect(native.signWithSystemAuth).not.toHaveBeenCalled();
  finish('message-only');
  await expect(pending).resolves.toBe('message-only');
  await expect(sdk.signWithSystemAuth(requests.biometric)).resolves.toBe('signed');
});

it('blocks overlapping work after a registration deadline until the native write settles', async () => {
  const { gate, sdk, listSigners } = fixture();
  let finish!: (value: boolean) => void;
  const native = { registerSignerSystemAuth: () => new Promise<boolean>(resolve => { finish = resolve; }) };
  const bound = gate.bind(native as unknown as FresnicaSdkPort, { listSigners });
  let pending!: Promise<boolean>;
  await gate.runExclusive(async () => { pending = bound.registerSignerSystemAuth(requests.passphrase); });
  await expect(sdk.signWithPassphrase(requests.passphrase)).rejects.toThrow('protection-busy');
  await expect(gate.runExclusive(async () => true)).rejects.toThrow('protection-busy');
  finish(true);
  await pending;
  await expect(sdk.signWithPassphrase(requests.passphrase)).resolves.toBe('signed');
});
