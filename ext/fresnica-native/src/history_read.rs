//! Public Horizon history projection and exact-scope native cursor/cache window.
//! Reference: dd4227b7 HorizonPublicReadGateway, HistoryEffectsProjection,
//! loadHistoryWindow, loadHistoryOperationDetails. Semantic classification is
//! performed by the original TS mappers; raw transaction envelopes never cross.
use std::collections::{HashSet,HashMap};
use serde_json::{Value,json,Map};
use base64::{engine::general_purpose::STANDARD,Engine};
use stellar_xdr::{ScVal,ScAddress,Limits,ReadXdr,WriteXdr};

pub const HISTORY_CACHE_LIMIT:usize=500;
const MAX_CURSOR:usize=256;

pub fn safe_cursor(s:&str)->bool{
    !s.is_empty()&&s.encode_utf16().count()<=MAX_CURSOR&&!s.chars().any(char::is_control)
}
pub fn encode(s:&str)->String{
    s.bytes().map(|b|if b.is_ascii_alphanumeric()||b"-._~".contains(&b){(b as char).to_string()}else{format!("%{b:02X}")}).collect()
}
fn project_predicate(v:&Value,depth:usize,visited:&mut usize)->Option<Value>{
    *visited+=1;if depth>10||*visited>128{return None;}
    let map=v.as_object()?;let mut out=Map::new();
    for (key,value) in map{
        let value=match key.as_str(){
            "unconditional" if value.is_boolean()=>value.clone(),
            "abs_before"|"absBefore"|"abs_before_epoch"|"absBeforeEpoch"|"rel_before"|"relBefore" if (value.is_string()||value.is_number())&&bounded(value,128)=>value.clone(),
            "not"=>project_predicate(value,depth+1,visited)?,
            "and"|"or"=>json!(value.as_array().filter(|a|a.len()<=32)?.iter().map(|v|project_predicate(v,depth+1,visited)).collect::<Option<Vec<_>>>()?),
            _=>return None,
        };out.insert(key.clone(),value);
    }Some(Value::Object(out))
}
fn bounded(value:&Value,max:usize)->bool {serde_json::to_vec(value).is_ok_and(|v|v.len()<=max)}
fn str_field<'a>(raw:&'a Value,key:&str,max:usize)->Option<&'a str>{
    raw.get(key).and_then(Value::as_str).filter(|s|!s.is_empty()&&s.len()<=max&&!s.chars().any(char::is_control))
}
pub fn timestamp_secs(value:&str)->Option<i64>{fresnica_client::parse_horizon_timestamp(value)}
fn hash(s:&str)->bool{s.len()==64&&s.bytes().all(|b|b.is_ascii_hexdigit())}
fn classic(s:&str)->bool{crate::ledger_read::validate_address(s).is_ok()}

// Match original mapHistoryOperationRecord's public field whitelist. The
// nested transaction link carries only exact hash+memo display context.
pub fn project(raw:&Value)->Result<Value,String>{
    let id=str_field(raw,"id",MAX_CURSOR).filter(|s|safe_cursor(s)).ok_or("node-read-protocol")?;
    let paging=str_field(raw,"paging_token",MAX_CURSOR).filter(|s|safe_cursor(s)).ok_or("node-read-protocol")?;
    let kind=str_field(raw,"type",100).ok_or("node-read-protocol")?;
    let created=str_field(raw,"created_at",128).filter(|s|timestamp_secs(s).is_some()).ok_or("node-read-protocol")?;
    let tx_hash=str_field(raw,"transaction_hash",64).filter(|s|hash(s)).ok_or("node-read-protocol")?;
    let source=str_field(raw,"source_account",56).filter(|s|classic(s)).ok_or("node-read-protocol")?;
    let mut out=Map::new();
    for (k,v) in [("id",id),("paging_token",paging),("type",kind),("created_at",created),("transaction_hash",tx_hash),("source_account",source)]{out.insert(k.into(),json!(v));}
    if let Some(v)=raw.get("transaction_successful").and_then(Value::as_bool){out.insert("transaction_successful".into(),json!(v));}
    const FIELDS:&[&str]=&[
        "asset_type","asset_code","asset_issuer","asset","source_asset_type","source_asset_code","source_asset_issuer",
        "buying_asset_type","buying_asset_code","buying_asset_issuer","selling_asset_type","selling_asset_code","selling_asset_issuer",
        "source_amount","from_muxed","from","to","to_muxed","amount","funder","account","starting_balance","trustor","trustee","limit",
        "authorize","authorize_to_maintain_liabilities","set_flags","clear_flags","sponsored_id","begin_sponsor","extend_to","bump_to","name",
        "claimant","balance_id","offer_id","price","price_r","liquidity_pool_id","reserves_deposited","reserves_received","shares_received","shares",
        "function","address","into","inflation_dest","home_domain","master_key_weight","low_threshold","med_threshold","high_threshold",
        "signer_key","signer_weight","account_id","claimable_balance_id","data_account_id","data_name","trustline_account_id",
        "trustline_asset","trustline_liquidity_pool_id","signer_account_id",
    ];
    for key in FIELDS{
        let Some(v)=raw.get(*key) else{continue;};
        let mapped=match *key{
            "price_r" if v.is_object()=>Some(json!({"n":v["n"].as_i64(),"d":v["d"].as_i64()})),
            "reserves_deposited"|"reserves_received"=>v.as_array().filter(|a|a.len()==2).map(|a|json!(a.iter().map(|leg|json!({"asset":leg["asset"].as_str().filter(|s|s.len()<=256),"amount":leg["amount"].as_str().filter(|s|s.len()<=128)})).collect::<Vec<_>>())),
            "set_flags"|"clear_flags"=>v.as_array().filter(|a|a.len()<=4&&a.iter().all(Value::is_number)).map(|a|json!(a)),
            _ if v.is_string()||v.is_number()||v.is_boolean()||v.is_null()=>bounded(v,4096).then(||v.clone()),
            _=>None,
        };
        if let Some(mapped)=mapped{out.insert((*key).into(),mapped);}
    }
    if let Some(claimants)=raw.get("claimants").and_then(Value::as_array).filter(|a|a.len()<=10){
        let projected=claimants.iter().map(|c|json!({"destination":c.get("destination"),"predicate":c.get("predicate").and_then(|v|project_predicate(v,0,&mut 0))})).collect::<Vec<_>>();
        out.insert("claimants".into(),json!(projected));
    }
    if let Some(events)=raw.get("asset_balance_changes").and_then(Value::as_array).filter(|a|a.len()<=128){
        let projected=events.iter().map(|e|{
            let mut m=Map::new();
            for key in ["type","amount","asset_type","asset_code","asset_issuer","from","to","destination_muxed_id"]{
                if let Some(v)=e.get(key).filter(|v|bounded(v,512)){m.insert(key.into(),v.clone());}
            }Value::Object(m)
        }).collect::<Vec<_>>();
        out.insert("asset_balance_changes".into(),json!(projected));
    }
    if let Some(tx)=raw.get("transaction_attr").filter(|v|v["hash"].as_str()==Some(tx_hash)){
        let mut m=Map::new();
        for key in ["hash","memo_type","memo"]{if let Some(v)=tx.get(key).and_then(Value::as_str).filter(|v|v.len()<=512){m.insert(key.into(),json!(v));}}
        out.insert("transaction_attr".into(),Value::Object(m));
    }
    if matches!(raw["function"].as_str(),Some("HostFunctionTypeHostFunctionTypeCreateContract"|"HostFunctionTypeHostFunctionTypeCreateContractV2"))&&raw["from"].as_str()==Some("address"){
        if let Some(address)=raw["address"].as_str().filter(|v|classic(v)||stellar_strkey::Contract::from_string(v).ok().is_some_and(|c|c.to_string().as_str()==*v)){
            out.insert("decodedDeployer".into(),json!(address));
        }
    }
    if raw["function"].as_str()==Some("HostFunctionTypeHostFunctionTypeInvokeContract"){
        if let Some((id,name))=decode_contract(raw){
            out.insert("decodedContractId".into(),json!(id));
            out.insert("decodedFunctionName".into(),json!(name));
        }
    }
    let row=Value::Object(out);
    if !bounded(&row,128*1024){return Err("node-read-protocol".into());}
    Ok(row)
}
fn decode_contract(raw:&Value)->Option<(String,String)>{
    let p=raw["parameters"].as_array().filter(|a|(2..=128).contains(&a.len()))?;
    let decode=|index:usize,kind:&str|->Option<ScVal>{
        let row=&p[index];if row["type"].as_str()!=Some(kind){return None;}
        let encoded=row["value"].as_str().filter(|v|v.len()<=512)?;
        let bytes=STANDARD.decode(encoded).ok()?;
        let value=ScVal::from_xdr(&bytes,Limits{depth:30,len:bytes.len()}).ok()?;
        if STANDARD.encode(value.to_xdr(Limits::none()).ok()?)!=encoded{return None;}
        Some(value)
    };
    let ScVal::Address(ScAddress::Contract(id))=decode(0,"Address")? else{return None;};
    let ScVal::Symbol(symbol)=decode(1,"Sym")? else{return None;};
    let function=std::str::from_utf8(symbol.0.as_slice()).ok()?.to_owned();
    Some((stellar_strkey::Contract(id.0.0).to_string().as_str().to_owned(),function))
}

// Explicit association rules from loadHistoryOperationDetails and per-kind
// helpers. Unknown operation types are source-owned only, never inferred.
pub fn associated(r:&Value,address:&str)->bool{
    if !classic(address){return false;}
    let source=r["source_account"].as_str().unwrap_or("");
    let kind=r["type"].as_str().unwrap_or("");
    let same=|k:&str|r[k].as_str()==Some(address);
    let claimant=||r["claimants"].as_array().is_some_and(|a|a.len()<=10&&a.iter().any(|c|c["destination"].as_str()==Some(address)));
    let owner=||["account_id","data_account_id","trustline_account_id","signer_account_id"].iter().any(|k|same(k));
    if r["transaction_successful"].as_bool()==Some(false){
        if source==address{return true;}
        return match kind{
            "payment"|"path_payment_strict_send"|"path_payment_strict_receive"=>same("to"),
            "clawback"=>same("from"),
            "create_account"=>r["funder"].as_str()==Some(source)&&same("account"),
            "change_trust"=>r["trustor"].as_str()==Some(source)&&same("asset_issuer"),
            "allow_trust"|"set_trust_line_flags"=>r["asset_issuer"].as_str()==Some(source)&&same("trustor"),
            "begin_sponsoring_future_reserves"=>same("sponsored_id"),
            "end_sponsoring_future_reserves"=>same("begin_sponsor"),
            "create_claimable_balance"=>claimant(),
            "account_merge"=>same("into"),
            "revoke_sponsorship"=>owner(),
            _=>false,
        };
    }
    match kind{
        "claim_claimable_balance"=>source==address&&same("claimant"),
        "create_claimable_balance"=>source==address||claimant(),
        "clawback"=>source==address||same("from"),
        "clawback_claimable_balance"=>source==address,
        "account_merge"=>source==address||same("into"),
        "revoke_sponsorship"=>source==address||owner(),
        "set_options"|"inflation"|"manage_data"|"bump_sequence"|"extend_footprint_ttl"|"restore_footprint"|
        "manage_sell_offer"|"manage_buy_offer"|"create_passive_sell_offer"|"liquidity_pool_deposit"|"liquidity_pool_withdraw"=>source==address,
        "allow_trust"|"set_trust_line_flags"=>source==address||same("trustor"),
        "begin_sponsoring_future_reserves"=>source==address||same("sponsored_id"),
        "end_sponsoring_future_reserves"=>source==address||same("begin_sponsor"),
        "invoke_host_function"=>source==address||(
            matches!(r["function"].as_str(),Some("HostFunctionTypeHostFunctionTypeInvokeContract"|"HostFunctionTypeHostFunctionTypeCreateContractV2"))&&
            r["asset_balance_changes"].as_array().is_some_and(|a|a.len()<=128&&a.iter().any(|e|e["from"].as_str()==Some(address)||e["to"].as_str()==Some(address)))),
        "change_trust"=>source==address||same("trustor")||same("trustee")||same("asset_issuer"),
        _=>source==address||["from","to","funder","account"].iter().any(|k|same(k)),
    }
}
pub fn effect_projection(raw:&Value,operation_id:&str)->Result<Value,String>{
    let link=raw["_links"]["operation"]["href"].as_str().ok_or("node-read-protocol")?;
    let path=link.split_once("://").and_then(|(_,rest)|rest.find('/').map(|i|&rest[i..])).map(|s|s.split(['?','#']).next().unwrap_or(""));
    if path!=Some(format!("/operations/{operation_id}").as_str()){return Err("node-read-protocol".into());}
    let kind=str_field(raw,"type",100).ok_or("node-read-protocol")?;
    let account=str_field(raw,"account",256).ok_or("node-read-protocol")?;
    let mut out=json!({"type":kind,"account":account});
    if let Some(v)=raw.get("balance_id").filter(|v|bounded(v,256)){out["balanceId"]=v.clone();}
    if let Some(v)=raw.get("amount").filter(|v|bounded(v,128)){out["amount"]=v.clone();}
    let asset=if matches!(kind,"claimable_balance_claimed"|"claimable_balance_created"){
        match raw["asset"].as_str(){
            Some("native")=>Some(json!({"kind":"native"})),
            Some(v) if v.split(':').count()==2=>v.split_once(':').map(|(c,i)|json!({"kind":"credit","code":c,"issuer":i})),
            _=>Some(json!({"kind":"unsupported"})),
        }
    }else if kind=="account_credited"{
        Some(match raw["asset_type"].as_str(){
            Some("native")=>json!({"kind":"native"}),
            Some("credit_alphanum4"|"credit_alphanum12")=>json!({"kind":"credit","code":raw["asset_code"].as_str(),"issuer":raw["asset_issuer"].as_str()}),
            _=>json!({"kind":"unsupported"}),
        })
    }else{None};
    if let Some(v)=asset{out["asset"]=v;}
    Ok(out)
}

fn cmp_paging(a:&Value,b:&Value)->std::cmp::Ordering{
    let left=a["paging_token"].as_str().unwrap_or("");
    let right=b["paging_token"].as_str().unwrap_or("");
    if left.bytes().all(|v|v.is_ascii_digit())&&right.bytes().all(|v|v.is_ascii_digit()){
        let l=left.trim_start_matches('0');let r=right.trim_start_matches('0');
        return r.len().cmp(&l.len()).then_with(||r.cmp(l));
    }
    timestamp_secs(b["created_at"].as_str().unwrap_or("")).cmp(&timestamp_secs(a["created_at"].as_str().unwrap_or("")))
}
fn id(row:&Value)->&str{row["id"].as_str().unwrap_or("")}
fn retain_proof(fresh:&mut Value,older:&Value){
    if fresh.get("claimableEffects").is_some(){return;}
    if ["id","transaction_hash","type","source_account","amount","asset","asset_type","asset_code","asset_issuer","balance_id","transaction_successful"].iter().all(|k|fresh[*k]==older[*k]){
        if let Some(proof)=older.get("claimableEffects").filter(|p|p["complete"]==true&&p["operationId"].as_str()==Some(id(fresh))) {fresh["claimableEffects"]=proof.clone();}
    }
}
#[derive(Clone)]
pub struct HistoryWindow{
    pub head_request:u64,
    base:Vec<Value>,
    fresh:Vec<Value>,
    seen:HashSet<String>,
    seen_cursors:HashSet<String>,
    next:Option<String>,
    pages:usize,
    overlap:bool,
    exists:bool,
    head_time:u64,
    carry:Option<Box<HistoryWindow>>,
    continuation:Option<Option<String>>,
}
impl HistoryWindow{
    pub fn new(head_request:u64,base:Vec<Value>)->Self{
        Self{head_request,base,fresh:vec![],seen:HashSet::new(),seen_cursors:HashSet::new(),next:None,pages:0,overlap:false,exists:true,head_time:0,carry:None,continuation:None}
    }
    pub fn with_previous(mut self,previous:Option<HistoryWindow>)->Self{
        if let Some(mut p)=previous.filter(|p|p.pages>0&&p.exists&&!p.fresh.is_empty()){
            p.carry=None;self.carry=Some(Box::new(p));
        }
        self
    }
    pub fn continuation_cursor(&self)->Option<Option<String>>{self.continuation.clone()}
    pub fn allows(&self,cursor:&str)->bool{self.pages>0&&self.next.as_deref()==Some(cursor)&&!self.seen_cursors.contains(cursor)}
    pub fn accept(&mut self,cursor:&str,mut rows:Vec<Value>,next:Option<String>,exists:bool,fetched:u64)->Result<(),String>{
        if self.pages>0&&(!self.allows(cursor)||exists!=self.exists){return Err("node-read-protocol".into());}
        if self.pages==0&&!cursor.is_empty(){return Err("node-read-request".into());}
        let mut page_ids=HashSet::new();
        if rows.iter().any(|r|id(r).is_empty()||self.seen.contains(id(r))||!page_ids.insert(id(r).to_owned())){
            return Err("node-read-protocol".into());
        }
        if next.as_ref().is_some_and(|s|!safe_cursor(s)||s==cursor||self.seen_cursors.contains(s)){return Err("node-read-protocol".into());}
        let head=self.pages==0;
        if head{self.head_time=fetched;self.exists=exists;}
        if !cursor.is_empty(){self.seen_cursors.insert(cursor.to_owned());}
        self.pages+=1;self.next=next;self.continuation=None;
        if let Some(anchor)=self.base.first(){if rows.iter().any(|r|id(r)==id(anchor)){self.overlap=true;}}
        self.seen.extend(page_ids);
        if head&&exists{
            if let Some(previous)=self.carry.take().filter(|p|p.fresh.first().is_some_and(|anchor|rows.iter().any(|r|id(r)==id(anchor)))){
                // New head overlaps a prior current-generation remote head:
                // continue its validated tail instead of resuming a disk cursor.
                self.next=previous.next.clone();self.continuation=Some(self.next.clone());
                self.pages=previous.pages.max(1);
                self.seen.extend(previous.seen);
                self.seen_cursors.extend(previous.seen_cursors);
                self.overlap|=previous.overlap;
                self.fresh=previous.fresh;
            }
        }
        for row in &mut rows{
            if let Some(old)=self.base.iter().chain(self.fresh.iter()).find(|o|id(o)==id(row)){retain_proof(row,old);}
        }
        let mut by_id:HashMap<String,Value>=self.fresh.drain(..).map(|r|(id(&r).to_owned(),r)).collect();
        for row in rows{by_id.insert(id(&row).to_owned(),row);}
        self.fresh=by_id.into_values().collect();self.fresh.sort_by(cmp_paging);self.fresh.truncate(HISTORY_CACHE_LIMIT);
        Ok(())
    }
    pub fn cache_rows(&self)->Option<(bool,u64,Vec<Value>)>{
        if self.pages==0{return None;}
        if !self.exists{return Some((false,self.head_time,vec![]));}
        if !self.base.is_empty()&&!self.overlap&&(!self.fresh.is_empty()||self.next.is_some()){return None;}
        let mut by_id:HashMap<String,Value>=if self.overlap{self.base.iter().map(|v|(id(v).to_owned(),v.clone())).collect()}else{HashMap::new()};
        for fresh in &self.fresh{by_id.insert(id(fresh).to_owned(),fresh.clone());}
        let mut rows=by_id.into_values().collect::<Vec<_>>();rows.sort_by(cmp_paging);rows.truncate(HISTORY_CACHE_LIMIT);
        Some((true,self.head_time,rows))
    }
    pub fn contains(&self,operation_id:&str)->bool{self.fresh.iter().any(|r|id(r)==operation_id)}
    pub fn attach_effects(&mut self,operation_id:&str,proof:&Value){
        if proof["operationId"].as_str()!=Some(operation_id)||proof["complete"]!=true{return;}
        for row in self.fresh.iter_mut().chain(self.base.iter_mut()).filter(|r|id(r)==operation_id){
            row["claimableEffects"]=proof.clone();
        }
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn row(n:&str)->Value{json!({"id":n,"paging_token":n,"created_at":"2026-01-01T00:00:00Z"})}
    const A:&str="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
    const B:&str="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
    #[test]fn projection_omits_envelopes_and_binds_effect_to_exact_operation(){
        let hash="ab".repeat(32);
        let raw=json!({"id":"123","paging_token":"9007199254740999","type":"payment","created_at":"2026-01-01T00:00:00Z",
            "transaction_hash":hash,"source_account":A,"from":A,"to":B,"amount":"1","asset_type":"native","transaction_successful":true,
            "transaction_attr":{"hash":hash,"memo_type":"id","memo":"123","envelope_xdr":"sensitive-transport-field"},
            "parameters":[{"type":"arbitrary","value":"excluded"}],"result_xdr":"excluded","price_r":{"n":1,"d":2,"envelope_xdr":"excluded"}});
        let p=project(&raw).unwrap();assert!(associated(&p,B));assert!(!p.to_string().contains("envelope_xdr"));
        assert_eq!(p["transaction_attr"]["memo"],"123");assert!(p.get("parameters").is_none());
        let eff=json!({"type":"account_credited","account":A,"asset_type":"native","amount":"1","_links":{"operation":{"href":"https://fixture.invalid/operations/123"}}});
        assert_eq!(effect_projection(&eff,"123").unwrap()["asset"]["kind"],"native");
        assert!(effect_projection(&eff,"124").is_err());
        let mut unrelated=p.clone();unrelated["source_account"]=json!(A);unrelated["to"]=json!(A);
        assert!(!associated(&unrelated,B));
    }
    #[test]fn manual_cursor_continues_after_original_automatic_page_limit(){
        let mut w=HistoryWindow::new(1,vec![]);let mut cursor=String::new();
        for i in (1..=130).rev(){
            let token=i.to_string();
            w.accept(&cursor,vec![row(&token)],Some(token.clone()),true,10).unwrap();cursor=token;
        }
        assert!(w.allows(&cursor));w.accept(&cursor,vec![row("0")],None,true,11).unwrap();
    }
    #[test]fn overlap_keeps_cache_only_after_live_anchor_and_uses_exact_opaque_ids(){
        let mut window=HistoryWindow::new(1,vec![row("9007199254740991"),row("9007199254740990")]);
        window.accept("",vec![row("9007199254740993")],Some("9007199254740993".into()),true,10).unwrap();
        assert!(window.cache_rows().is_none());assert!(!window.allows("9007199254740991"));
        window.accept("9007199254740993",vec![row("9007199254740991")],Some("9007199254740991".into()),true,11).unwrap();
        let (_,time,rows)=window.cache_rows().unwrap();assert_eq!(time,10);
        assert_eq!(rows.iter().map(id).collect::<Vec<_>>(),vec!["9007199254740993","9007199254740991","9007199254740990"]);
        assert!(window.accept("9007199254740991",vec![row("9007199254740991")],None,true,12).is_err());
    }
    #[test]fn validated_current_session_tail_survives_overlapping_head(){
        let mut old=HistoryWindow::new(1,vec![]);
        old.accept("",vec![row("100"),row("99")],Some("99".into()),true,10).unwrap();
        old.accept("99",vec![row("98"),row("97")],Some("97".into()),true,12).unwrap();
        let cached=old.cache_rows().unwrap().2;
        let mut fresh=HistoryWindow::new(2,cached).with_previous(Some(old));
        fresh.accept("",vec![row("101"),row("100")],Some("100".into()),true,15).unwrap();
        assert_eq!(fresh.continuation_cursor(),Some(Some("97".into())));
        assert!(fresh.allows("97"));assert!(!fresh.allows("100"));
        fresh.accept("97",vec![row("96")],None,true,16).unwrap();
        assert_eq!(fresh.cache_rows().unwrap().2.iter().map(id).collect::<Vec<_>>(),vec!["101","100","99","98","97","96"]);
    }
    #[test]fn missing_anchor_exhaustion_retains_unproven_cache_as_stale(){
        let mut w=HistoryWindow::new(2,vec![row("9")]);
        w.accept("",vec![row("12")],None,true,10).unwrap();
        assert!(w.cache_rows().is_none());
    }
}
