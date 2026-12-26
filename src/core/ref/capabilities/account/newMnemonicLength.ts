export type NewMnemonicWordCount = '24' | '12';
export type NewMnemonicLanguage = 'english' | 'chinese_simplified' | 'chinese_traditional';

export type NewMnemonicOption = Readonly<{
  language: NewMnemonicLanguage;
  count: NewMnemonicWordCount;
}>;

export const DEFAULT_NEW_MNEMONIC_WORD_COUNT: NewMnemonicWordCount = '24';
export const DEFAULT_NEW_MNEMONIC_OPTION: NewMnemonicOption = Object.freeze({
  language: 'english',
  count: DEFAULT_NEW_MNEMONIC_WORD_COUNT,
});

export function mnemonicGenerationStrength(count: NewMnemonicWordCount = DEFAULT_NEW_MNEMONIC_WORD_COUNT): 128 | 256 {
  return count === '12' ? 128 : 256;
}
