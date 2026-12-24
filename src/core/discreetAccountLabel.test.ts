import {expect,test} from "nsh/test";
import {discreetAccountLabel} from "./ref/discreetAccountLabel";
import {formatPublicAddress} from "./ref/formatPublicAddress";
test("exact original hidden-account label never includes address, abbreviation or alternate full identifier",()=>{
  const address="G"+"A".repeat(55);
  expect(discreetAccountLabel({label:"Daily",address})).toBe("Daily");
  expect(discreetAccountLabel({label:"Personal "+address,address})).toBe(undefined);
  expect(discreetAccountLabel({label:formatPublicAddress(address),address})).toBe(undefined);
  expect(discreetAccountLabel({label:"C"+"B".repeat(55),address})).toBe(undefined);
});
