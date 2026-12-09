//! A stand-in for WebDE-auth, for testing pairing and tickets by hand.
//! Not a login service: it signs whatever it's told to.
//!
//! ```text
//! fake_auth KEYFILE pair CODE NAME URL      # prints the body for POST /api/pair
//! fake_auth KEYFILE check CODE NAME URL REPLY  # checks WebDE's answer
//! fake_auth KEYFILE ticket INSTANCE USER DEVICE [LIFETIME]
//! fake_auth KEYFILE drop INSTANCE DEVICE    # prints the body for POST /api/auth/drop
//! ```
//!
//! KEYFILE holds the private key; it's made on first use.

use webde_ticket::{Message, PairReply, PairRequest, Signer};

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let usage = || -> ! {
        eprintln!("usage: fake_auth KEYFILE (pair CODE NAME URL | check CODE NAME URL REPLY | ticket INSTANCE USER DEVICE [LIFETIME] | drop INSTANCE DEVICE)");
        std::process::exit(2)
    };
    if args.len() < 2 {
        usage();
    }
    let signer = match std::fs::read(&args[0]) {
        Ok(k) => Signer::from_pkcs8(&k).expect("not a key"),
        Err(_) => {
            let s = Signer::generate();
            std::fs::write(&args[0], s.pkcs8()).expect("can't save the key");
            s
        }
    };
    let a = |i: usize| args.get(i).map(String::as_str).unwrap_or_else(|| usage());
    match a(1) {
        "pair" => {
            let req = PairRequest::new(a(2), signer.public_key(), a(3), a(4)).expect("not a pairing code");
            println!("{}", serde_json::to_string(&req).unwrap());
        }
        "check" => {
            let req = PairRequest::new(a(2), signer.public_key(), a(3), a(4)).expect("not a pairing code");
            let reply: PairReply = serde_json::from_str(a(5)).expect("not a pairing reply");
            if reply.check(a(2), &req) {
                println!("{}", reply.instance);
            } else {
                eprintln!("the reply doesn't match the code");
                std::process::exit(1);
            }
        }
        "ticket" => {
            let lifetime = args.get(5).and_then(|l| l.parse().ok()).unwrap_or(120);
            println!("{}", signer.sign(&Message::ticket(a(2), a(3), "password", a(4), "", now(), lifetime)));
        }
        "drop" => {
            let token = signer.sign(&Message::drop_device(a(2), a(3), now()));
            println!("{}", serde_json::json!({ "token": token }));
        }
        _ => usage(),
    }
}
