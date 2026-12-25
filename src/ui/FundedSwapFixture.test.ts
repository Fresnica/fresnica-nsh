import {expect,open,test} from 'nsh/test';

const src='USD:GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR';
const dst='USD:GDFJHLAXAUMHA4OWPOB4P7YO72AQR2HMIUYFOXLXE2DZGM633K7HZDQP';
const path=['XLM','EUR:GBXHUHG5FGYLPD6RHL2MKWMP572O6KUXCZXDZJXS4T57ZTMAKBN7DWXN'];
test('Actual Swap review freezes full structured quote, Back obtains a fresh quote and changed ledger blocks old authorization',async()=>{
  let payer='';
  const app=await open('./__fixtures__/FundedSwapFixture.tsx',{height:2600,width:390});
  await app.press('Open funded Swap');await app.waitFor('Fixture sequence 1');
  payer=app.texts().find(value=>value.startsWith('Fixture selected address '))?.slice('Fixture selected address '.length)??'';
  expect(/^G[A-Z2-7]{55}$/.test(payer)).toBe(true);
  await app.clear('Send amount');await app.type('Send amount','1.25');
  await app.press('Select asset');await app.type('Custom asset (CODE:ISSUER)',dst);await app.press('Done');
  await app.waitFor('Prepare Swap');await app.press('Prepare Swap');await app.waitFor('Quoted receive amount');
  let text=app.texts().join('\n');
  expect(text).toContain(payer);expect(text).toContain('1.25 '+src);expect(text).toContain('2.0000000 '+dst);expect(text).toContain('1.9800000 '+dst);expect(text).toContain([src,...path,dst].join(' → '));expect(text).toContain('0.0000100 XLM');expect(text).toContain('Stellar Mainnet');expect(text).toContain('1 USD = 1.6 USD');expect(text).not.toContain('OPAQUE NATIVE ENGLISH');
  expect(app.texts()).toContain('Fixture preparations 1.25');
  await app.press('Back');await app.waitFor('Send amount');expect(app.value('Send amount')).toBe('1.25');
  await app.clear('Send amount');await app.type('Send amount','2');await app.waitFor('Prepare Swap');await app.press('Prepare Swap');await app.waitFor('Quoted receive amount');
  text=app.texts().join('\n');expect(text).toContain('2 '+src);expect(text).toContain('3.0000000 '+dst);expect(text).toContain('2.9700000 '+dst);expect(text).not.toContain('1.9800000 '+dst);expect(app.texts()).toContain('Fixture preparations 1.25,2');
  // Invalidate the exact reviewed source ledger context without issuing any sign/POST call.
  await app.press('Fixture change ledger sequence');await app.waitFor('Fixture sequence 2');
  if(app.texts().includes('Continue'))expect(app.enabled('Continue')).toBe(false);
  expect(app.texts()).not.toContain('Verify App Passphrase');
});
