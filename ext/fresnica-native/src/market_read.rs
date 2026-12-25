//! Exact public market / claimable page validation from dd4227b7
//! StellarMarketGateway, HorizonClaimableGateway, records and predicate.
use serde_json::{Value,json};
use std::{collections::{HashSet,HashMap},time::Duration};
use crate::ledger_read::{read_json,records,Lease};

pub fn decimal_cursor(s:&str)->bool{(1..=40).contains(&s.len())&&s.bytes().all(|b|b.is_ascii_digit())}
pub fn claim_id(s:&str)->bool{s.len()==72&&s.starts_with("00000000")&&s.bytes().all(|b|b.is_ascii_hexdigit())}
fn asset_id(s:&str)->Option<String>{
    if s=="native"||s=="XLM"{return Some("XLM".into());}
    let (code,issuer)=s.split_once(':')?;
    if !(1..=12).contains(&code.len())||!code.bytes().all(|b|b.is_ascii_alphanumeric())||crate::ledger_read::validate_address(issuer).is_err(){return None;}
    Some(format!("{code}:{issuer}"))
}
fn positive_amount(s:&str)->Option<i64>{
    let (whole,fraction)=s.split_once('.').map_or((s,None),|(w,f)|(w,Some(f)));
    if !(1..=15).contains(&whole.len())||(whole.len()>1&&whole.starts_with('0'))||
        !whole.bytes().all(|b|b.is_ascii_digit())||
        fraction.is_some_and(|f|!(1..=7).contains(&f.len())||!f.bytes().all(|b|b.is_ascii_digit())){return None;}
    crate::policy::parse_stroops_i64(s).ok().filter(|n|*n>0)
}
pub fn offer_json(o:&fresnica_client::OpenOffer)->Value{
    json!({"offerId":o.offer_id.to_string(),"seller":o.seller,"selling":o.selling,"buying":o.buying,
      "amount":o.amount,"price":o.price,"price_n":o.price_n,"price_d":o.price_d,
      "lastModifiedLedger":o.last_modified_ledger,"lastModifiedTime":o.last_modified_time})
}
pub fn offer_from_horizon(raw:&Value,address:&str)->Result<Value,String>{
    let id=raw["id"].as_str().and_then(|s|s.parse::<i64>().ok().filter(|n|*n>0&&n.to_string()==s)).ok_or("node-read-protocol")?;
    let o=fresnica_client::OpenOffer::from_horizon(raw.clone()).map_err(|_|"node-read-protocol")?;
    if o.offer_id!=id||o.seller!=address||asset_id(&o.selling).is_none()||asset_id(&o.buying).is_none()||o.selling==o.buying||
        positive_amount(&o.amount).is_none()||o.price_n<=0||o.price_d<=0{return Err("node-read-protocol".into());}
    Ok(offer_json(&o))
}
pub fn claimable_row(raw:&Value,address:&str)->Result<Value,String>{
    let id=raw["id"].as_str().filter(|v|claim_id(v)).ok_or("node-read-protocol")?;
    let amount=raw["amount"].as_str().filter(|v|positive_amount(v).is_some()).ok_or("node-read-protocol")?;
    let sponsor=raw["sponsor"].as_str().filter(|v|v.encode_utf16().count()<=128).ok_or("node-read-protocol")?;
    let asset=raw["asset"].as_str().filter(|s|*s=="native"||s.contains(':')).and_then(asset_id).ok_or("node-read-protocol")?;
    let claimants=raw["claimants"].as_array().filter(|v|(1..=10).contains(&v.len())).ok_or("node-read-protocol")?;
    let matches=claimants.iter().filter(|r|r["destination"].as_str()==Some(address)).collect::<Vec<_>>();
    if matches.len()!=1{return Err("node-read-protocol".into());}
    let predicate=matches[0].get("predicate").cloned().unwrap_or(Value::Null);
    if serde_json::to_vec(&predicate).map_or(true,|v|v.len()>32*1024){return Err("node-read-protocol".into());}
    let time=raw["last_modified_time"].as_str().filter(|v|v.len()<=128);
    let mut flags=vec![];
    if asset!="XLM"{
        flags.push("untrusted-credit-asset");
        let stroops=positive_amount(amount).unwrap();
        if stroops<=100_000{flags.push("dust-amount");}
        if stroops>=1_000_000_000_000{flags.push("large-untrusted-amount");}
    }
    Ok(json!({"id":id,"asset":asset,"amount":amount,"sponsor":sponsor,"claimant":address,"claimantsCount":claimants.len(),
      "predicate":predicate,"lastModifiedTime":time,"ledgerTime":time,
      "risk":if asset=="XLM"{"SAFE"}else{"SUSPECT"},"riskFlags":flags}))
}
pub fn classify_claimables(rows:&mut [Value],now:i64){
    let mut count=HashMap::<String,usize>::new();
    for row in rows.iter(){
        if let Some(sponsor)=row["sponsor"].as_str().filter(|s|!s.is_empty()){
            if row["ledgerTime"].as_str().and_then(fresnica_client::parse_horizon_timestamp).is_some_and(|t|t>=now-86400&&t<=now+60){
                *count.entry(sponsor.into()).or_default()+=1;
            }
        }
    }
    for row in rows.iter_mut(){
        if row["asset"]=="XLM"{continue;}
        let burst=row["sponsor"].as_str().is_some_and(|s|count.get(s).copied().unwrap_or(0)>=3);
        let amount=row["amount"].as_str().and_then(positive_amount).unwrap_or(0);
        if burst{if let Some(a)=row["riskFlags"].as_array_mut(){a.push(json!("sponsor-burst-24h"));}}
        row["risk"]=json!(if amount>=1_000_000_000_000||burst&&amount<=100_000{"SPAM"}else{"SUSPECT"});
    }
}
pub fn fetch_complete(lease:&Lease,claimable:bool,mut current:impl FnMut()->Result<(),String>)->Result<Vec<Value>,String>{
    fetch_complete_with(&lease.address,claimable,|path|{current()?;read_json(&lease.endpoint,path,Duration::from_secs(10)).map_err(|e|e.bridge_error())})
}
fn fetch_complete_with(address:&str,claimable:bool,mut read:impl FnMut(&str)->Result<Option<Value>,String>)->Result<Vec<Value>,String>{
    let page_size=if claimable{50}else{200};
    let mut cursor=String::new();let mut cursors=HashSet::new();let mut ids=HashSet::new();let mut rows=Vec::new();
    for _ in 0..20{
        let base=if claimable{format!("/claimable_balances?claimant={address}&order=asc&limit=50")}else{format!("/accounts/{address}/offers?limit=200&order=asc")};
        let path=format!("{base}{}",if cursor.is_empty(){String::new()}else{format!("&cursor={cursor}")});
        let Some(value)=read(&path)? else{
            if !claimable&&cursor.is_empty()&&read(&format!("/accounts/{address}"))?.is_none(){return Ok(vec![]);}
            return Err("node-read-protocol".into());
        };
        let page=records(&value,page_size).map_err(|e|e.bridge_error())?;
        for raw in page{
            let row=if claimable{claimable_row(raw,address)?}else{offer_from_horizon(raw,address)?};
            let id=row[if claimable{"id"}else{"offerId"}].as_str().ok_or("node-read-protocol")?;
            if !ids.insert(id.to_owned()){return Err("node-read-protocol".into());}
            rows.push(row);
        }
        if page.len()<page_size{
            if claimable{classify_claimables(&mut rows,crate::policy::now_unix_secs());}
            return Ok(rows);
        }
        let next=page.last().and_then(|r|r["paging_token"].as_str()).filter(|v|decimal_cursor(v)&&*v!=cursor&&cursors.insert((*v).to_owned())).ok_or("node-read-protocol")?;
        cursor=next.to_owned();
    }
    Err((if claimable{"claimable-list-incomplete"}else{"market-list-incomplete"}).into())
}
#[derive(Debug)]
enum Predicate{Always,Before(i64,bool),Not(Box<Predicate>),And(Vec<Predicate>),Or(Vec<Predicate>)}
fn parse_predicate(v:&Value,depth:usize,visited:&mut usize)->Option<Predicate>{
    *visited+=1;if depth>10||*visited>128{return None;}
    let fields=v.as_object()?;if fields.len()!=1{return None;}
    let (key,val)=fields.iter().next()?;
    match key.as_str(){
        "unconditional" if val.as_bool()==Some(true)=>Some(Predicate::Always),
        "abs_before"|"absBefore"|"rel_before"|"relBefore"=>{
            let seconds=if let Some(s)=val.as_str(){if s.is_empty()||!s.bytes().all(|b|b.is_ascii_digit()){return None;}s.parse::<i64>().ok()?}else{val.as_i64()?};
            if !(0..=9_007_199_254_740_991).contains(&seconds){return None;}
            Some(Predicate::Before(seconds,key.starts_with("rel")))
        }
        "not"=>Some(Predicate::Not(Box::new(parse_predicate(val,depth+1,visited)?))),
        "and"|"or"=>{
            let vals=val.as_array().filter(|a|(1..=32).contains(&a.len()))?;
            let children=vals.iter().map(|v|parse_predicate(v,depth+1,visited)).collect::<Option<Vec<_>>>()?;
            Some(if key=="and"{Predicate::And(children)}else{Predicate::Or(children)})
        }
        _=>None,
    }
}
fn truth(p:&Predicate,now:i64)->Option<bool>{match p{
    Predicate::Always=>Some(true),
    Predicate::Before(seconds,false)=>Some(now<*seconds),
    Predicate::Before(_,true)=>None, // Horizon modified time is not creation epoch.
    Predicate::Not(child)=>truth(child,now).map(|b|!b),
    Predicate::And(children)=>{let vals=children.iter().map(|p|truth(p,now)).collect::<Vec<_>>();if vals.contains(&Some(false)){Some(false)}else if vals.contains(&None){None}else{Some(true)}},
    Predicate::Or(children)=>{let vals=children.iter().map(|p|truth(p,now)).collect::<Vec<_>>();if vals.contains(&Some(true)){Some(true)}else if vals.contains(&None){None}else{Some(false)}},
}}
pub fn claimable_available(predicate:&Value,now:i64)->bool{
    parse_predicate(predicate,0,&mut 0).and_then(|p|truth(&p,now))==Some(true)
}
pub fn claimable_by_id(endpoint:&str,address:&str,id:&str)->Result<Option<Value>,String>{
    if !claim_id(id)||crate::ledger_read::validate_address(address).is_err(){return Err("node-read-request".into());}
    match read_json(endpoint,&format!("/claimable_balances/{id}"),Duration::from_secs(10)).map_err(|e|e.bridge_error())?{
        None=>Ok(None),
        Some(raw)=>{let row=claimable_row(&raw,address)?;if row["id"].as_str()!=Some(id){return Err("node-read-protocol".into());}Ok(Some(row))}
    }
}
pub fn verify_claim(endpoint:&str,address:&str,id:&str,expected:Option<&Value>)->Result<Value,String>{
    let row=claimable_by_id(endpoint,address,id)?.ok_or("claimable-record-stale-or-claimed")?;
    if expected.is_some_and(|expected|["id","amount","asset","claimant","predicate"].iter().any(|k|expected[*k]!=row[*k])){
        return Err("claimable-record-stale-or-claimed".into());}
    if !claimable_available(&row["predicate"],crate::policy::now_unix_secs()){return Err("claimable-predicate-unavailable".into());}
    let account=read_json(endpoint,&format!("/accounts/{address}"),Duration::from_secs(10)).map_err(|e|e.bridge_error())?.ok_or("claimable-account-inactive")?;
    if account["account_id"].as_str()!=Some(address){return Err("claimable-account-inactive".into());}
    if let Some((code,issuer))=row["asset"].as_str().and_then(|s|s.split_once(':')){
        if !account["balances"].as_array().is_some_and(|a|a.iter().any(|b|b["asset_code"].as_str()==Some(code)&&b["asset_issuer"].as_str()==Some(issuer)&&b["is_authorized"].as_bool()==Some(true))){
            return Err("claimable-trustline-required".into());
        }
    }
    Ok(row)
}
#[cfg(test)]
mod tests{
    use super::*;
    const A:&str="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
    const B:&str="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
    fn cb(i:usize)->Value{json!({"id":format!("00000000{i:064x}"),"paging_token":i.to_string(),"asset":"native","amount":"1.0","sponsor":B,"claimants":[{"destination":A,"predicate":{"unconditional":true}}]})}
    #[test]fn claimables_page_completeness_and_duplicate_cursor(){
        let mut calls=0;let rows=fetch_complete_with(A,true,|path|{
            calls+=1;
            if calls==1{Ok(Some(json!({"_embedded":{"records":(1..=50).map(cb).collect::<Vec<_>>()}})))}
            else{assert!(path.ends_with("cursor=50"));Ok(Some(json!({"_embedded":{"records":[cb(51)]}})))}
        }).unwrap();assert_eq!(rows.len(),51);
        assert!(fetch_complete_with(A,true,|_|Ok(Some(json!({"_embedded":{"records":(1..=50).map(cb).collect::<Vec<_>>()}})))).is_err());
    }
    fn offer(i:usize,seller:&str)->Value{json!({"id":i.to_string(),"paging_token":i.to_string(),"seller":seller,
        "selling":{"asset_type":"native"},"buying":{"asset_type":"credit_alphanum4","asset_code":"USD","asset_issuer":B},
        "amount":"1.0","price":"2.0000000","price_r":{"n":2,"d":1},"last_modified_ledger":100})}
    #[test]fn offers_exhaust_full_pages_and_reject_wrong_seller(){
        let mut calls=0;
        let rows=fetch_complete_with(A,false,|path|{
            calls+=1;
            if calls==1{
                assert!(path.contains("limit=200&order=asc"));
                Ok(Some(json!({"_embedded":{"records":(1..=200).map(|i|offer(i,A)).collect::<Vec<_>>()}})))
            }else{
                assert!(path.ends_with("cursor=200"));
                Ok(Some(json!({"_embedded":{"records":[offer(201,A)]}})))
            }
        }).unwrap();
        assert_eq!(rows.len(),201);assert_eq!(rows[200]["price_n"],2);
        assert!(fetch_complete_with(A,false,|_|Ok(Some(json!({"_embedded":{"records":[offer(1,B)]}})))).is_err());
        assert!(fetch_complete_with(A,false,|_|Ok(Some(json!({"_embedded":{"records":(1..=200).map(|i|offer(i,A)).collect::<Vec<_>>()}})))).is_err());
    }
    #[test]fn claimable_matching_claimant_and_relative_unknown(){
        let mut row=cb(1);row["claimants"]=json!([{"destination":B,"predicate":{"unconditional":true}}]);assert!(claimable_row(&row,A).is_err());
        row["sponsor"]=json!(A);assert!(claimable_row(&row,A).is_err());
        assert!(!claimable_available(&json!({"rel_before":"500"}),100));
        assert!(!claimable_available(&json!({"unconditional":true,"rel_before":"500"}),100));
        assert!(claimable_available(&json!({"not":{"abs_before":"100"}}),100));
    }
}
