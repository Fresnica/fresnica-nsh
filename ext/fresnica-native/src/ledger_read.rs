//! Native Horizon read transport. Original: dd4227b7 platform/stellar/HorizonAccountEffects.ts
//! and horizonReadHttp.ts. NSH drains a bounded local event queue; network transport is SSE.
use serde_json::{Value, json};
use std::{collections::{HashMap, VecDeque}, io::Read, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicUsize, Ordering}}, time::{Duration, SystemTime}};

const MAX_RESPONSE: usize = 512 * 1024;
const MAX_EVENT: usize = 32 * 1024;
const MAX_QUEUE: usize = 128;
const MAX_STREAMS: usize = 4;

#[derive(Clone, Debug)]
pub struct ReadFailure { pub kind: &'static str, pub retry_after_ms: Option<u64> }
impl ReadFailure {
    pub fn new(kind: &'static str) -> Self { Self { kind, retry_after_ms: None } }
    pub fn json(&self) -> Value { json!({"ok":false,"kind":self.kind,"retryAfterMs":self.retry_after_ms}) }
    pub fn bridge_error(&self) -> String {
        match self.retry_after_ms {
            Some(n) => format!("node-read-{} retryAfterMs={n}", self.kind),
            None => format!("node-read-{}",self.kind),
        }
    }
}
pub fn retry_after(value: Option<&str>, now: SystemTime) -> Option<u64> {
    let text = value?.trim();
    if text.is_empty() || text.len() > 128 { return None; }
    let ms = if text.bytes().all(|c| c.is_ascii_digit()) {
        text.parse::<u64>().ok()?.checked_mul(1000)?
    } else { u64::try_from(httpdate::parse_http_date(text).ok()?.duration_since(now).ok()?.as_millis()).ok()? };
    (ms <= 4_503_599_627_370_495).then_some(ms)
}
fn http_failure(status: u16, retry: Option<&str>) -> ReadFailure {
    ReadFailure { kind: if status == 429 {"rate-limited"} else if status >= 500 {"unavailable"} else {"request"}, retry_after_ms:retry_after(retry,SystemTime::now()) }
}
fn transport_failure(error: &ureq::Error) -> ReadFailure {
    ReadFailure::new(if error.to_string().to_ascii_lowercase().contains("timeout") {"timeout"} else {"unavailable"})
}
pub fn validate_address(address:&str) -> Result<(), String> {
    let parsed=stellar_strkey::ed25519::PublicKey::from_string(address).map_err(|_| "node-read-request")?;
    if parsed.to_string().as_str()!=address { return Err("node-read-request".into()); }
    Ok(())
}
fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder().http_status_as_error(false).max_redirects(0)
        .timeout_global(Some(timeout)).build().into()
}
pub fn read_json(endpoint:&str,path:&str, timeout:Duration) -> Result<Option<Value>, ReadFailure> {
    let mut response=agent(timeout).get(&format!("{endpoint}{path}")).header("Accept","application/json").call().map_err(|e|transport_failure(&e))?;
    let status=response.status().as_u16();
    if status==404 { return Ok(None); }
    if !(200..300).contains(&status) { return Err(http_failure(status,response.headers().get("Retry-After").and_then(|v|v.to_str().ok()))); }
    let mut bytes=Vec::new();
    response.body_mut().as_reader().take(8*1024*1024+1).read_to_end(&mut bytes).map_err(|_|ReadFailure::new("unavailable"))?;
    if bytes.len()>8*1024*1024 {return Err(ReadFailure::new("protocol"));}
    serde_json::from_slice(&bytes).map(Some).map_err(|_|ReadFailure::new("protocol"))
}
pub fn probe(endpoint:&str) -> Result<String,ReadFailure> {
    let value=read_json(endpoint,"/",Duration::from_secs(25))?.ok_or(ReadFailure::new("protocol"))?;
    value.get("network_passphrase").and_then(Value::as_str).filter(|s|!s.is_empty()).map(str::to_owned).ok_or(ReadFailure::new("protocol"))
}
pub fn records(value:&Value, limit:usize) -> Result<&Vec<Value>,ReadFailure> {
    value.get("_embedded").and_then(|v|v.get("records")).and_then(Value::as_array)
        .filter(|arr|arr.len()<=limit).ok_or(ReadFailure::new("protocol"))
}
fn token(value:&Value) -> Result<String,ReadFailure> {
    value.get("paging_token").and_then(Value::as_str).filter(|s|!s.is_empty()&&s.encode_utf16().count()<=256&&!s.contains(['\r','\n','\0']))
        .map(str::to_owned).ok_or(ReadFailure::new("protocol"))
}
pub fn latest(endpoint:&str,address:&str)->Result<Value,ReadFailure>{
    let Some(body)=read_json(endpoint,&format!("/accounts/{address}/effects?order=desc&limit=1"),Duration::from_secs(10))? else{return Ok(json!({"ok":true,"exists":false,"token":null}));};
    let rows=records(&body,1)?;
    let t=rows.first().map(token).transpose()?;
    Ok(json!({"ok":true,"exists":true,"token":t}))
}
pub fn missing(endpoint:&str,address:&str)->Result<bool,ReadFailure>{
    match read_json(endpoint,&format!("/accounts/{address}"),Duration::from_secs(10))? {
        None=>Ok(true),Some(v) if v.get("account_id").and_then(Value::as_str)==Some(address)=>Ok(false),_=>Err(ReadFailure::new("protocol"))
    }
}
fn encode(value:&str)->String {
    value.bytes().map(|b|if b.is_ascii_alphanumeric()||b"-._~".contains(&b){(b as char).to_string()}else{format!("%{b:02X}")}).collect()
}

#[derive(Default)]
struct Parser { line:Vec<u8>, data:Vec<String>, event:String, size:usize, first:bool, skip_lf:bool }
impl Parser {
    fn feed(&mut self, bytes:&[u8], mut emit:impl FnMut(String)->Result<(),ReadFailure>)->Result<(),ReadFailure>{
        for &b in bytes {
            if self.skip_lf {self.skip_lf=false;if b==b'\n'{continue;}}
            if b==b'\r'||b==b'\n' {
                self.skip_lf=b==b'\r';
                let line=std::mem::take(&mut self.line);
                self.size+=line.len();
                if self.size>MAX_EVENT{return Err(ReadFailure::new("protocol"));}
                let mut line=std::str::from_utf8(&line).map_err(|_|ReadFailure::new("protocol"))?;
                if !self.first {self.first=true;line=line.strip_prefix('\u{feff}').unwrap_or(line);}
                if line.is_empty() {
                    if self.event=="close"||self.event=="error"{return Err(ReadFailure::new("protocol"));}
                    if !self.data.is_empty()&&(self.event.is_empty()||self.event=="message"){
                        let value:Value=serde_json::from_str(&self.data.join("\n")).map_err(|_|ReadFailure::new("protocol"))?;
                        emit(token(&value)?)?;
                    }
                    self.data.clear();self.event.clear();self.size=0;
                }else if !line.starts_with(':'){
                    let (field,v)=line.split_once(':').unwrap_or((line,""));
                    let v=v.strip_prefix(' ').unwrap_or(v);
                    match field{"data"=>self.data.push(v.to_owned()),"event"=>self.event=v.to_owned(),_=>{}}
                }
            }else{
                self.line.push(b);if self.line.len()+self.size>MAX_EVENT{return Err(ReadFailure::new("protocol"));}
            }
        }
        Ok(())
    }
}
struct Stream {cancel:AtomicBool,queue:Mutex<VecDeque<Value>>, agent:ureq::Agent}
impl Stream {
    fn new()->Self {
        // Each stream owns its own pool. Shutdown therefore interrupts only
        // this stream, leaving other streams and ordinary ledger reads alone.
        let agent=ureq::Agent::config_builder().http_status_as_error(false).max_redirects(0)
            .timeout_global(Some(Duration::from_secs(40)))
            .timeout_resolve(Some(Duration::from_secs(10)))
            .timeout_connect(Some(Duration::from_secs(10))).build().into();
        Self{cancel:AtomicBool::new(false),queue:Mutex::new(VecDeque::new()),agent}
    }
    fn stop(&self){
        self.cancel.store(true,Ordering::Release);
        // ureq 3.5.2 shuts all registered default transports down, including
        // an idle response body or TLS handshake. A pending DNS/connect cannot
        // register a transport after shutdown and is bounded by its own limit.
        self.agent.clone().shutdown();
    }
    fn push(&self,v:Value)->Result<(),ReadFailure>{
        if self.cancel.load(Ordering::Acquire){return Err(ReadFailure::new("superseded"));}
        let mut q=self.queue.lock().map_err(|_|ReadFailure::new("protocol"))?;
        if q.len()>=MAX_QUEUE{return Err(ReadFailure::new("protocol"));}
        q.push_back(v);Ok(())
    }
    fn fail(&self,reason:&str,failure:Option<ReadFailure>){
        if self.cancel.load(Ordering::Acquire){return;}
        if let Ok(mut q)=self.queue.lock(){
            // Never silently drop a token; overflow forces REST reconciliation/reconnect.
            if q.len()>=MAX_QUEUE{q.clear();}
            q.push_back(json!({"kind":"failure","reason":reason,"failureKind":failure.as_ref().map(|f|f.kind),"retryAfterMs":failure.and_then(|f|f.retry_after_ms)}));
        }
    }
}
struct Worker(Arc<AtomicUsize>);
impl Drop for Worker {fn drop(&mut self){self.0.fetch_sub(1,Ordering::AcqRel);}}
fn stream_worker(stream:&Stream,endpoint:&str,address:&str,cursor:&str){
    if stream.cancel.load(Ordering::Acquire){return;}
    let url=format!("{endpoint}/accounts/{address}/effects?cursor={}&order=asc",encode(if cursor.is_empty(){"now"}else{cursor}));
    // Rotate at the bounded connection deadline. Explicit stop shuts down
    // this stream's transport without waiting for a quiet server.
    let started=std::time::Instant::now();
    let response=stream.agent.get(&url).header("Accept","text/event-stream").call();
    let mut response=match response{Ok(r)=>r,Err(_)=>{stream.fail("failed",None);return;}};
    let status=response.status().as_u16();
    if status!=200{
        stream.fail(if status==400||status==410{"cursor-rejected"}else{"failed"},
            if status==429||status>=500{Some(http_failure(status,response.headers().get("Retry-After").and_then(|v|v.to_str().ok())))}else{None});
        return;
    }
    let content=response.headers().get("Content-Type").and_then(|v|v.to_str().ok()).unwrap_or("");
    if !content.split(';').next().unwrap_or("").trim().eq_ignore_ascii_case("text/event-stream"){
        stream.fail("failed",None);return;
    }
    if stream.push(json!({"kind":"open"})).is_err(){return;}
    let mut reader=response.body_mut().as_reader();
    let mut parser=Parser::default();let mut chunk=[0u8;4096];let mut total=0;
    loop{
        if stream.cancel.load(Ordering::Acquire){return;}
        match reader.read(&mut chunk){
            Ok(0)=>{stream.fail("failed",None);return;}
            Ok(n)=>{
                total+=n;if total>MAX_RESPONSE{stream.fail("rotate",None);return;}
                if parser.feed(&chunk[..n],|t|stream.push(json!({"kind":"effect","token":t}))).is_err(){
                    stream.fail("failed",None);return;
                }
            }
            Err(e)=>{
                let message=e.to_string().to_ascii_lowercase();
                let rotate=started.elapsed()>=Duration::from_secs(39)||e.kind()==std::io::ErrorKind::TimedOut
                    ||message.contains("timeout")||message.contains("timed out");
                stream.fail(if rotate{"rotate"}else{"failed"},None);return;
            }
        }
    }
}

#[derive(Clone,Debug)]
pub struct Lease { pub network:String,pub name:String,pub address:String,pub endpoint:String,pub resource:String,pub generation:u64,pub request:u64 }
impl Lease {
    pub fn key(&self)->String{format!("ledger-v2:{}:{}:{}:{}:{}",self.network,hex::encode(sha2::Sha256::digest(self.name.as_bytes())),self.address,hex::encode(sha2::Sha256::digest(self.endpoint.as_bytes())),self.resource)}
    // Contract observations are persisted by network/address/cid, not local
    // account label. Alias wallets therefore share admission for the same row.
    fn ownership_key(&self)->String{
        if self.resource.starts_with("contract:"){format!("contract-owner:{}:{}:{}",self.network,self.address,self.resource)}
        else{self.key()}
    }
}
use sha2::Digest;
pub struct LedgerReads { pub history:HashMap<String,crate::history_read::HistoryWindow>,generation:u64, seq:u64, latest:HashMap<String,u64>, streams:HashMap<String,Arc<Stream>>,workers:Arc<AtomicUsize> }
impl Default for LedgerReads{
    fn default()->Self{Self{history:HashMap::new(),generation:0,seq:0,latest:HashMap::new(),streams:HashMap::new(),workers:Arc::new(AtomicUsize::new(0))}}
}
impl LedgerReads{
    pub fn generation(&self)->u64{self.generation}
    pub fn issue(&mut self,network:String,name:String,address:String,endpoint:String,resource:&str)->Lease{
        self.seq+=1;
        let lease=Lease{network,name,address,endpoint,resource:resource.to_owned(),generation:self.generation,request:self.seq};
        self.latest.insert(lease.ownership_key(),lease.request);lease
    }
    pub fn current(&self,l:&Lease)->bool{self.generation==l.generation&&self.latest.get(&l.ownership_key())==Some(&l.request)}
    pub fn retire(&mut self){self.generation+=1;self.latest.clear();self.history.clear();for (_,s) in self.streams.drain(){s.stop();}}
    pub fn start_stream(&mut self,endpoint:String,address:String,cursor:String)->Result<String,String>{
        if cursor.encode_utf16().count()>256||cursor.contains(['\r','\n','\0']){return Err("node-read-request".into());}
        if self.streams.len()>=MAX_STREAMS||self.workers.load(Ordering::Acquire)>=MAX_STREAMS{return Err("node-read-unavailable".into());}
        self.seq+=1;let id=format!("effects-{}-{}",self.generation,self.seq);
        let stream=Arc::new(Stream::new());
        self.workers.fetch_add(1,Ordering::AcqRel);
        let worker=Worker(self.workers.clone());let s=stream.clone();
        std::thread::Builder::new().name("fresnica-account-effects".into()).spawn(move||{let _worker=worker;stream_worker(&s,&endpoint,&address,&cursor);})
            .map_err(|_|"node-read-unavailable")?;
        self.streams.insert(id.clone(),stream);Ok(id)
    }
    pub fn drain_stream(&self,id:&str)->Value{
        let events=self.streams.get(id).and_then(|s|s.queue.lock().ok().map(|mut q|q.drain(..).collect::<Vec<_>>())).unwrap_or_default();
        json!({"events":events,"active":self.streams.contains_key(id)})
    }
    pub fn stop_stream(&mut self,id:&str)->bool{
        if let Some(s)=self.streams.remove(id){s.stop();true}else{false}
    }
}
impl Drop for LedgerReads {fn drop(&mut self){self.retire();}}
#[cfg(test)]
mod tests{
    use super::*;
    #[test] fn sse_chunks_and_opaque_tokens(){
        let mut p=Parser::default();let mut out=vec![];
        for chunk in [b"\xef\xbb\xbf:hello\r".as_slice(),b"\ndata: {\"paging_token\":\"9007199254740999\"}\r\n\r",b"\n"]{
            p.feed(chunk,|t|{out.push(t);Ok(())}).unwrap();
        }
        assert_eq!(out,vec!["9007199254740999"]);
        assert!(p.feed(b"data: {\"paging_token\":\"x\\n\"}\n\n",|_|Ok(())).is_err());
        assert!(Parser::default().feed(&vec![b'a';MAX_EVENT+1],|_|Ok(())).is_err());
    }
    // Local synthetic HTTP transport: never contact a public Horizon or a real wallet.
    fn fixture(response: String)->(String,std::thread::JoinHandle<String>){
        use std::{net::TcpListener,io::{Read,Write}};
        let listener=TcpListener::bind(("127.0.0.1",0)).unwrap();
        let endpoint=format!("http://{}",listener.local_addr().unwrap());
        let handle=std::thread::spawn(move||{
            let (mut socket,_)=listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut request=Vec::new();let mut buf=[0u8;1024];
            while !request.ends_with(b"\r\n\r\n"){
                let n=socket.read(&mut buf).unwrap();if n==0{break;}request.extend_from_slice(&buf[..n]);
                if request.len()>16*1024{panic!("oversized fixture request");}
            }
            socket.write_all(response.as_bytes()).unwrap();
            String::from_utf8(request).unwrap()
        });
        (endpoint,handle)
    }
    #[test] fn http_typed_404_retry_and_malformed(){
        let (url,job)=fixture("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into());
        assert!(read_json(&url,"/account",Duration::from_secs(3)).unwrap().is_none());job.join().unwrap();
        let (url,job)=fixture("HTTP/1.1 429 Too Many Requests\r\nRetry-After: 25\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into());
        let failure=read_json(&url,"/account",Duration::from_secs(3)).unwrap_err();
        assert_eq!(failure.kind,"rate-limited");assert_eq!(failure.retry_after_ms,Some(25000));job.join().unwrap();
        let (url,job)=fixture("HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\n{".into());
        assert_eq!(read_json(&url,"/account",Duration::from_secs(3)).unwrap_err().kind,"protocol");job.join().unwrap();
    }
    #[test] fn account_latest_distinguishes_empty_active_from_authoritative_404(){
        let body=r#"{"_embedded":{"records":[]}}"#;
        let (url,job)=fixture(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()));
        let value=latest(&url,"FIXTURE").unwrap();assert_eq!(value["exists"],true);assert!(value["token"].is_null());job.join().unwrap();
        let (url,job)=fixture("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into());
        let value=latest(&url,"FIXTURE").unwrap();assert_eq!(value["exists"],false);assert!(value["token"].is_null());job.join().unwrap();
        let (url,job)=fixture("HTTP/1.1 410 Gone\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into());
        let stream=Stream::new();
        stream_worker(&stream,&url,"FIXTURE","old");job.join().unwrap();
        assert_eq!(stream.queue.lock().unwrap()[0]["reason"],"cursor-rejected");
    }
    #[test] fn native_effects_connects_with_event_stream_and_resume_cursor(){
        let body=": heartbeat\r\ndata: {\"paging_token\":\"opaque+%9007199254740999\"}\r\n\r\n";
        let (url,job)=fixture(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()));
        let s=Stream::new();
        stream_worker(&s,&url,"FIXTURE","opaque+%9007199254740998");
        let req=job.join().unwrap();
        assert!(req.contains("/accounts/FIXTURE/effects?cursor=opaque%2B%259007199254740998&order=asc"));
        assert!(req.to_ascii_lowercase().contains("accept: text/event-stream"));
        let q=s.queue.lock().unwrap();
        assert_eq!(q[0]["kind"],"open");assert_eq!(q[1]["token"],"opaque+%9007199254740999");assert_eq!(q[2]["kind"],"failure");
    }
    // A real local response which remains open without finishing the body.
    // Joining the fixture verifies that native cancellation reached the peer,
    // not merely that old callbacks were hidden from the UI.
    fn stalled_sse_fixture()->(String,std::thread::JoinHandle<bool>){
        use std::{net::TcpListener,io::{Read,Write}};
        let listener=TcpListener::bind(("127.0.0.1",0)).unwrap();
        let endpoint=format!("http://{}",listener.local_addr().unwrap());
        let handle=std::thread::spawn(move||{
            let (mut socket,_)=listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut request=Vec::new();let mut buf=[0u8;1024];
            while !request.ends_with(b"\r\n\r\n"){
                let n=socket.read(&mut buf).unwrap();
                if n==0{return false;}
                request.extend_from_slice(&buf[..n]);
                assert!(request.len()<=16*1024);
            }
            let comment=": heartbeat\n\n";
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n{:X}\r\n{}\r\n",comment.len(),comment).as_bytes()).unwrap();
            match socket.read(&mut buf){
                Ok(0)=>true,
                Err(e)=>matches!(e.kind(),std::io::ErrorKind::ConnectionReset|std::io::ErrorKind::ConnectionAborted),
                _=>false,
            }
        });
        (endpoint,handle)
    }
    fn wait_for(mut ready:impl FnMut()->bool){
        let deadline=std::time::Instant::now()+Duration::from_secs(2);
        while !ready(){
            assert!(std::time::Instant::now()<deadline,"timed out waiting for native stream");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    fn await_open(r:&LedgerReads,id:&str){
        wait_for(||r.drain_stream(id)["events"].as_array().unwrap().iter().any(|v|v["kind"]=="open"));
    }
    #[test] fn stalled_sse_stop_is_immediate_and_isolates_agent_pool(){
        let mut r=LedgerReads::default();
        let (url,peer)=stalled_sse_fixture();
        let a=r.start_stream(url,"FIXTURE".into(),"".into()).unwrap();
        let (url,other_peer)=stalled_sse_fixture();
        let b=r.start_stream(url,"FIXTURE".into(),"".into()).unwrap();
        await_open(&r,&a);await_open(&r,&b);
        assert_eq!(r.workers.load(Ordering::Acquire),2);
        let started=std::time::Instant::now();
        assert!(r.stop_stream(&a));
        assert!(peer.join().unwrap(),"peer saw no shutdown");
        wait_for(||r.workers.load(Ordering::Acquire)==1);
        assert!(started.elapsed()<Duration::from_secs(2),"idle read did not interrupt promptly");
        assert_eq!(r.drain_stream(&a),json!({"events":[],"active":false}));
        assert!(!other_peer.is_finished(),"stopping A canceled B's independent agent");
        assert_eq!(r.drain_stream(&b),json!({"events":[],"active":true}));
        r.retire();
        assert!(other_peer.join().unwrap(),"retire did not shut down remaining stream");
        wait_for(||r.workers.load(Ordering::Acquire)==0);
    }
    #[test] fn rapid_retire_reopen_releases_idle_workers(){
        let mut r=LedgerReads::default();
        for _ in 0..(MAX_STREAMS*2){
            let (url,peer)=stalled_sse_fixture();
            let id=r.start_stream(url,"FIXTURE".into(),"".into()).unwrap();
            await_open(&r,&id);
            r.retire();
            assert_eq!(r.drain_stream(&id),json!({"events":[],"active":false}));
            assert!(peer.join().unwrap(),"retired stream left its socket open");
            wait_for(||r.workers.load(Ordering::Acquire)==0);
            assert!(r.streams.is_empty());
        }
    }
    #[test] fn retired_native_queue_cannot_deliver_old_events_and_alias_token_uses_one_owner(){
        let mut r=LedgerReads::default();
        let stream=Arc::new(Stream::new());
        r.streams.insert("old".into(),stream.clone());
        stream.push(json!({"kind":"effect","token":"old"})).unwrap();
        r.retire();
        assert_eq!(r.drain_stream("old"),json!({"events":[],"active":false}));
        assert!(stream.push(json!({"kind":"effect","token":"late"})).is_err());
        let old=r.issue("mainnet".into(),"A".into(),"G".into(),"https://a".into(),"contract:C");
        let current=r.issue("mainnet".into(),"B".into(),"G".into(),"https://a".into(),"contract:C");
        assert!(!r.current(&old));assert!(r.current(&current));
    }
    #[test] fn generations_and_read_races(){
        let mut r=LedgerReads::default();
        let issue=|r:&mut LedgerReads|r.issue("testnet".into(),"w".into(),"G".into(),"https://a".into(),"balances");
        let old=issue(&mut r);let next=issue(&mut r);assert!(!r.current(&old));assert!(r.current(&next));
        r.retire();assert!(!r.current(&next));assert!(!r.current(&issue(&mut LedgerReads::default())));
        assert_eq!(retry_after(Some("5"),SystemTime::UNIX_EPOCH),Some(5000));
        assert_eq!(retry_after(Some("Thu, 01 Jan 1970 00:00:05 GMT"),SystemTime::UNIX_EPOCH),Some(5000));
        assert_eq!(retry_after(Some("-1"),SystemTime::UNIX_EPOCH),None);
    }
}
