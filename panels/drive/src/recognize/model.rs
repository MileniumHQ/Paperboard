//! A model, as an ONNX file holds it. rten runs them: it's written in Rust, so nothing has to come along with
//! Drive, and it uses what the processor has.
use std::{path::Path, sync::Arc};

use pictures::Result;
use rten::{RunOptions, ThreadPool, Value};
use rten_tensor::prelude::*;

pub struct Model {
    own: rten::Model,
    /// One: the other processors are for everything else that the computer does.
    threads: Arc<ThreadPool>,
}

impl Model {
    pub fn open(file: &Path) -> Result<Self> {
        Self::read(std::fs::read(file)?)
    }

    pub fn read(file: Vec<u8>) -> Result<Self> {
        Ok(Self { own: rten::Model::load(file)?, threads: Arc::new(ThreadPool::with_num_threads(1)) })
    }

    /// What it says for these, by what they're called in it.
    pub fn run<const N: usize>(&self, inputs: impl IntoIterator<Item = (&'static str, Value)>, says: [&str; N]) -> Result<[Vec<f32>; N]> {
        let inputs = inputs.into_iter().map(|(name, own)| Ok((self.own.node_id(name)?, own.into()))).collect::<Result<Vec<_>>>()?;
        let mut ids = Vec::new();
        for name in says {
            ids.push(self.own.node_id(name)?);
        }
        let options = RunOptions::default().with_thread_pool(Some(self.threads.clone()));
        let said = self.own.run(inputs, &ids, Some(options))?;
        let numbers = said.into_iter().map(|own| if let Value::FloatTensor(own) = own { Ok(own.to_vec()) } else { Err("a model said something else") });
        let numbers = numbers.collect::<std::result::Result<Vec<_>, _>>()?;
        numbers.try_into().map_err(|_| "a model said too little".into())
    }

    /// What it says for a picture of this size, with each color on its own.
    pub fn look<const N: usize>(&self, name: &'static str, side: usize, colors: Vec<f32>, says: [&str; N]) -> Result<[Vec<f32>; N]> {
        self.run([(name, Value::from_shape([1, 3, side, side], colors)?)], says)
    }
}
