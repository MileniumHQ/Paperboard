//! AI apps that reach this computer's blocks through Cloud. Each message comes with what a passkey
//! allowed its app, and only that much of `mcp` answers.
use std::{cell::RefCell, collections::HashMap, rc::Rc, time::Duration};

use serde_json::{Value, json};
use tokio::{
    task::{JoinSet, spawn_local},
    time::timeout,
};

use super::{
    codec::Key,
    contract::SignedGrant,
    door::Granted,
    trust::{Trust, now},
};
use crate::{doing::Agent, mcp};

/// How many calls go on at once.
const CALLS: usize = 32;
/// The grant doesn't hold. The numbers are JSON-RPC's own errors, or in `cloud/types.ts`.
const INVALID: i32 = -32001;
/// It holds, but not for this.
const FORBIDDEN: i32 = -32003;

/// What an app may be allowed, which is more than one tool each only by name. Making a panel isn't among it: that's done with
/// files on this computer, which an app that's elsewhere doesn't have.
const TOOLS: [(&str, &str); 6] = [
    ("search_blocks", "discover"),
    ("read_block", "read"),
    ("run_block", "run"),
    ("run_dangerous_block", "run_dangerous"),
    // Each app only has runs of its own
    ("wait_for_run", "run"),
    ("wait_for_run", "run_dangerous"),
];

/// The apps, by their grants and what those allow, with what they're doing. That goes on while Cloud is away, and ends with
/// the grant.
pub type Apps = Rc<RefCell<HashMap<(Key, Vec<&'static str>), Rc<Agent>>>>;

/// The calls over one connection to Cloud. They end with it.
pub struct Calls {
    trust: Rc<Trust>,
    apps: Apps,
    going: JoinSet<(Key, Value)>,
}

impl Calls {
    pub fn new(trust: Rc<Trust>, apps: Apps) -> Self {
        Self { trust, apps, going: JoinSet::new() }
    }

    /// The answer, unless that takes a while: then `next` has it.
    pub fn hear(&mut self, id: Key, signed: SignedGrant, message: Value) -> Option<Value> {
        let rpc = message.get("id").filter(|id| id.is_string() || id.is_number()).cloned();
        let failed = |code: i32, why: &str| Some(mcp::failure(rpc.as_ref().unwrap_or(&Value::Null), code, why));
        let Some(link) = self.trust.link() else { return failed(INVALID, "This computer isn't linked to Paperboard Cloud.") };
        let granted = match Granted::check(signed, &link.trusted, &self.trust.keys.id, now()) {
            Ok(granted) => Rc::new(granted),
            Err(why) => return failed(INVALID, &format!("This access doesn't hold: {why}.")),
        };
        if let Err(why) = self.trust.use_grant(&granted) {
            return failed(INVALID, &format!("This access doesn't hold: {why}."));
        }
        let Some(method) = message["method"].as_str() else { return failed(-32600, "This isn't a request.") };
        let scopes = &granted.grant().scopes;
        let tools: Vec<_> = TOOLS.iter().filter(|(_, scope)| scopes.iter().any(|own| own == scope)).map(|(tool, _)| *tool).collect();
        let allows = |tool: &Value| tool.as_str().is_some_and(|tool| tools.contains(&tool));
        match method {
            // Each message stands alone here, so there's nothing to begin or to call off
            "notifications/initialized" | "notifications/cancelled" => return Some(Value::Null),
            "initialize" | "ping" | "tools/list" => {}
            "tools/call" if allows(&message["params"]["name"]) => {}
            "tools/call" => return failed(FORBIDDEN, "The user didn't allow this app to use that tool."),
            _ => return failed(FORBIDDEN, &format!("There's no method {method} here.")),
        }
        let Some(rpc) = rpc.clone() else { return Some(Value::Null) };
        if self.going.len() >= CALLS {
            return failed(-32000, "Too much goes on at once. Try again soon.");
        }
        let (trust, method) = (self.trust.clone(), method.to_string());
        let seen: Vec<Value> = mcp::tools().as_array().into_iter().flatten().filter(|tool| allows(&tool["name"])).cloned().collect();
        let app = self.app(&granted, tools);
        self.going.spawn_local(async move {
            let answered = tokio::select! {
                answer = mcp::answer(&app, &method, &message["params"]) => answer,
                // Taken back while it went on
                () = trust.until(|| trust.holds(&granted, now()).is_err()) => None,
            };
            let answer = match answered {
                Some(mut result) => {
                    if method == "tools/list" {
                        result = json!({ "tools": seen });
                    }
                    json!({ "jsonrpc": "2.0", "id": rpc, "result": result })
                }
                None => mcp::failure(&rpc, INVALID, "This access doesn't hold anymore."),
            };
            (id, answer)
        });
        None
    }

    /// Only what's kept here for it lasts from one message to the next.
    fn app(&self, granted: &Rc<Granted>, tools: Vec<&'static str>) -> Rc<Agent> {
        let id = (granted.grant().grant_id.clone(), tools);
        if let Some(known) = self.apps.borrow().get(&id) {
            return known.clone();
        }
        let app = Agent::elsewhere(id.1.clone());
        self.apps.borrow_mut().insert(id.clone(), app.clone());
        let (apps, trust, granted) = (self.apps.clone(), self.trust.clone(), granted.clone());
        spawn_local(async move {
            let left = Duration::from_millis(granted.grant().expires_at.saturating_sub(now()));
            // quiet: that it's over is also an end
            let _ = timeout(left, trust.until(|| trust.holds(&granted, now()).is_err())).await;
            apps.borrow_mut().remove(&id);
        });
        app
    }

    /// The next one that's done. Waiting for it can be given up.
    pub async fn next(&mut self) -> (Key, Value) {
        match self.going.join_next().await {
            Some(Ok(done)) => done,
            // A mistake in one ends the whole program, and nothing else ends them
            Some(Err(_)) | None => std::future::pending().await,
        }
    }
}
