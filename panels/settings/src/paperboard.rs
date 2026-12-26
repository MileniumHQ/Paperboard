//! Asks Paperboard's own blocks, on this computer and on others.
use std::collections::HashMap;

use paper::{
    ComputerInfo, Opening,
    blocks::{BlockAnswer, BlockAsk, BlockNews, BlockWant, PAPERBOARD},
    panel::{Event, Panel},
};
use serde_json::Value;
use tokio::sync::{mpsc::UnboundedSender, oneshot, watch};

use crate::News;

/// Something that's asked, on a line of its own.
struct Asked {
    ask: BlockAsk,
    /// The computer's name.
    of: String,
    far: watch::Sender<f64>,
    told: oneshot::Sender<Result<Value, String>>,
}

pub struct Paperboard {
    asked: HashMap<u64, Asked>,
    /// Takes what comes of it.
    pub news: UnboundedSender<News>,
}

impl Paperboard {
    pub fn new(news: UnboundedSender<News>) -> Self {
        Self { asked: HashMap::new(), news }
    }

    /// Runs a command there. Until it's done, `far` says how far it is, from 0 to 1.
    pub fn run(
        &mut self,
        panel: &mut Panel,
        on: &ComputerInfo,
        lang: &str,
        command: &str,
        inputs: Value,
        far: watch::Sender<f64>,
    ) -> impl Future<Output = Result<Value, String>> + Send + use<> {
        let inputs = if let Value::Object(inputs) = inputs { inputs } else { Default::default() };
        self.ask(panel, on, lang, BlockWant::Run { block: format!("command.{command}"), inputs }, far)
    }

    pub fn ask(
        &mut self,
        panel: &mut Panel,
        on: &ComputerInfo,
        lang: &str,
        want: BlockWant,
        far: watch::Sender<f64>,
    ) -> impl Future<Output = Result<Value, String>> + Send + use<> {
        let computer = if on.id == panel.own().id { String::new() } else { on.id.clone() };
        let line = panel.open_line(Opening { panel: PAPERBOARD.into(), computer, ..Default::default() });
        let ask = BlockAsk { ask: 1, lang: lang.into(), want };
        let (told, went) = oneshot::channel();
        self.asked.insert(line, Asked { ask, of: on.name.clone(), far, told });
        async move { went.await.expect("it's always told") }
    }

    pub fn hear(&mut self, panel: &mut Panel, event: &Event) {
        let (line, went) = match event {
            Event::Line { line, .. } => {
                if let Some(asked) = self.asked.get(line) {
                    panel.tell(*line, &asked.ask);
                }
                return;
            }
            Event::Heard { line, message } => match serde_json::from_value(message.clone()) {
                Ok(BlockAnswer { news: BlockNews::Progress { done }, .. }) => {
                    if let Some(asked) = self.asked.get(line) {
                        asked.far.send_replace(done);
                    }
                    return;
                }
                Ok(BlockAnswer { news: BlockNews::Happened { value } | BlockNews::Done { value }, .. }) => (line, Ok(value)),
                Ok(BlockAnswer { news: BlockNews::Failed { why }, .. }) => (line, Err(why)),
                Err(error) => (line, Err(error.to_string())),
            },
            Event::Lost { line, why } => {
                let Some(asked) = self.asked.get(line) else { return };
                let (title, message) = why.say(&asked.ask.lang, "Paperboard", &asked.of);
                (line, Err(if message.is_empty() { title } else { message }))
            }
            _ => return,
        };
        if let Some(asked) = self.asked.remove(line) {
            panel.hang_up(*line);
            // quiet: whoever asked doesn't wait for it anymore
            let _ = asked.told.send(went);
        }
    }
}
