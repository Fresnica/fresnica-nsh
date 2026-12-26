import type { AccountSignerRepository } from '../../capabilities/account/AccountSignerRepository';
import type { FresnicaSdkPort } from '../../capabilities/ports/FresnicaSdkPort';
export type OnboardingProvisioningDependencies = Readonly<{ networkId: string; repository: AccountSignerRepository; sdk: FresnicaSdkPort; createId: (kind?: 'account' | 'signer') => string; now: () => Date }>;
